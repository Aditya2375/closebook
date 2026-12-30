// One router for both the local dev server and the serverless deployment.
// The browser keeps the run state and sends it back with each stage, so no
// request depends on a warm instance holding memory.
import path from 'node:path';
import { createRun, runStage, STAGES, scoreRun, loadDataset } from './pipeline.js';
import { makeLlm } from './llm.js';
import { config } from './config.js';

const DATASET_DIR = path.join(process.cwd(), 'data', 'ledgerworks-nov-2026');
let labelsCache = null;
function labels() {
  if (labelsCache) return labelsCache;
  try { labelsCache = loadDataset(DATASET_DIR).truth; } catch { labelsCache = null; }
  return labelsCache;
}
const buckets = new Map();

function rateLimit(ip) {
  const now = Date.now();
  const b = buckets.get(ip) || { tokens: 40, at: now };
  const refill = Math.floor((now - b.at) / 6000); // 10 per minute
  b.tokens = Math.min(40, b.tokens + refill);
  b.at = now;
  if (b.tokens <= 0) return false;
  b.tokens -= 1;
  buckets.set(ip, b);
  return true;
}

function json(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(payload);
}

export function createRouter() {
  return async function route(req, res, body) {
    const url = new URL(req.url, 'http://localhost');
    // /api/run is the single write endpoint: the cmd field picks the operation.
    if (url.pathname === '/api/run' && body && body.cmd) {
      url.pathname = body.cmd === 'start' ? '/api/run/start'
        : body.cmd === 'stage' ? '/api/run/stage'
        : body.cmd === 'resolve' ? '/api/run/resolve'
        : body.cmd === 'export' ? '/api/export'
        : '/api/unknown';
    }
    const ip = (req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket?.remoteAddress || 'local';

    if (url.pathname === '/api/health') {
      return json(res, 200, { ok: true, model_configured: Boolean(process.env.NVIDIA_API_KEY), stages: STAGES });
    }

    if (url.pathname === '/api/run/start' && req.method === 'POST') {
      const state = createRun({ datasetDir: DATASET_DIR, learnedAliases: (body && body.learned_aliases) || {} });
      const { truth, ...clientState } = state;
      return json(res, 200, {
        state: clientState,
        dataset: {
          name: state.dataset,
          transactions: state.txns.length,
          invoices: state.invoices.length,
          bills: state.bills.length,
          vendors: state.vendors.length,
          customers: state.customers.length,
          window: `${state.txns[0].date} to ${state.txns[state.txns.length - 1].date}`,
          labelled: Boolean(state.truth)
        }
      });
    }

    if (url.pathname === '/api/run/stage' && req.method === 'POST') {
      if (!rateLimit(ip)) return json(res, 429, { error: 'Too many runs from this address. Give it a minute.' });
      const { state, stage } = body || {};
      if (!state || !STAGES.includes(stage)) return json(res, 400, { error: 'state and a known stage are required' });
      const events = [];
      const llm = makeLlm({ budget: config.llmCallsPerRun, trace: (e) => events.push(e) });
      // The labels stay on the server: the browser never sees the answer key.
      const withLabels = { ...state, truth: state.truth || labels() };
      try {
        const out = await runStage({ state: withLabels, stage, llm });
        const { truth, ...clientState } = out.state;
        out.state = clientState;
        out.events = [...events, ...out.events];
        out.state.metrics = out.state.metrics || (stage === 'report' ? scoreRun(out.state) : null);
        out.llm = { calls: llm.stats.calls, prompt_tokens: llm.stats.promptTokens, completion_tokens: llm.stats.completionTokens, provider: llm.stats.provider };
        return json(res, 200, out);
      } catch (err) {
        return json(res, 500, { error: String(err.message || err).slice(0, 300), stage });
      }
    }

    if (url.pathname === '/api/run/resolve' && req.method === 'POST') {
      const { state, txn_id, action, alias_from, alias_to, note } = body || {};
      if (!state || !txn_id) return json(res, 400, { error: 'state and txn_id are required' });
      const decision = state.decisions.find((d) => d.txn_id === txn_id);
      if (!decision) return json(res, 404, { error: 'no decision for that line' });
      if (!['accepted', 'rejected', 'deferred'].includes(action)) return json(res, 400, { error: 'action must be accepted, rejected or deferred' });
      decision.human = { action, at: new Date().toISOString(), note: note || '' };
      if (action === 'accepted') {
        decision.status = 'resolved_by_human';
        state.settled = state.settled || {};
        for (const doc of decision.doc_ids || []) state.settled[doc] = [...(state.settled[doc] || []), txn_id];
      }
      if (alias_from && alias_to) {
        state.learned_aliases = { ...(state.learned_aliases || {}), [alias_from]: alias_to };
      }
      state.metrics = scoreRun({ ...state, truth: state.truth || labels() });
      const { truth, ...clientState } = state;
      return json(res, 200, { state: clientState });
    }

    if (url.pathname === '/api/export' && req.method === 'POST') {
      const { state, kind } = body || {};
      if (!state) return json(res, 400, { error: 'state is required' });
      if (kind === 'journal') {
        const head = 'entry,date,account,debit,credit,narration,ref\n';
        const rows = (state.journal || []).map((l) => [l.entry, l.date, l.account, l.debit, l.credit, `"${String(l.narration).replace(/"/g, "'")}"`, l.ref].join(',')).join('\n');
        return json(res, 200, { filename: `closebook-journal-${state.dataset}.csv`, content: head + rows });
      }
      if (kind === 'close_pack') {
        const { closePack } = await import('./pipeline.js');
        return json(res, 200, { filename: `closebook-close-pack-${state.dataset}.html`, content: closePack(state) });
      }
      if (kind === 'ledger') {
        const rows = (state.decisions || []).map((d) => JSON.stringify({ run: state.run_id, txn: d.txn_id, status: d.status, class: d.klass, docs: d.doc_ids, source: d.source, note: d.note, human: d.human || null, checks: d.checks }));
        return json(res, 200, { filename: `closebook-decisions-${state.dataset}.jsonl`, content: rows.join('\n') });
      }
      return json(res, 400, { error: 'kind must be journal, close_pack or ledger' });
    }

    return json(res, 404, { error: 'not found' });
  };
}

export function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 8e6) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}
