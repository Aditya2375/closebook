// Stage machine for one close.
//
// Each stage takes the run state and returns the next state plus the events it
// produced. The browser drives the stages one at a time, so a cold serverless
// instance never has to hold a long request open, and the whole run can be
// replayed from the state the client keeps.
import fs from 'node:fs';
import path from 'node:path';
import { parseCsv, rupees, uid, nowIso } from './util.js';
import { normalizeStage } from './agents/normalizer.js';
import { matchStage } from './agents/matcher.js';
import { investigateStage } from './agents/investigator.js';
import { verifyStage } from './agents/verifier.js';
import { buildTools } from './tools.js';

export const STAGES = ['normalise', 'match', 'investigate', 'verify', 'report'];

export function loadDataset(dir) {
  const read = (f) => parseCsv(fs.readFileSync(path.join(dir, f), 'utf8'));
  const dataset = {
    name: path.basename(dir),
    txns: read('bank_statement.csv').map((r) => ({
      txn_id: r.txn_id, date: r.date, value_date: r.value_date, narration: r.narration, ref: r.ref,
      debit: r.debit ? Number(r.debit) : 0, credit: r.credit ? Number(r.credit) : 0, balance: Number(r.balance)
    })),
    invoices: read('sales_invoices.csv').map((r) => ({ ...r, amount: Number(r.amount) })),
    bills: read('purchase_bills.csv').map((r) => ({ ...r, amount: Number(r.amount) })),
    vendors: read('vendor_master.csv'),
    customers: read('customer_master.csv')
  };
  const truthPath = path.join(dir, 'ground_truth.json');
  dataset.truth = fs.existsSync(truthPath) ? JSON.parse(fs.readFileSync(truthPath, 'utf8')) : null;
  return dataset;
}

export function createRun({ datasetDir, learnedAliases = {} }) {
  const data = loadDataset(datasetDir);
  return {
    run_id: uid('run'),
    dataset: data.name,
    started_at: nowIso(),
    stage: 'ready',
    txns: data.txns,
    invoices: data.invoices,
    bills: data.bills,
    vendors: data.vendors,
    customers: data.customers,
    truth: data.truth,
    learned_aliases: learnedAliases,
    proposals: [],
    queue: [],
    decisions: [],
    journal: [],
    close_pack: null,
    summary_text: '',
    metrics: null,
    counters: { llm_calls: 0, tool_calls: 0 }
  };
}

function makeCtx(state, events) {
  const settledDocs = new Set(state.decisions.filter((d) => d.status === 'matched').flatMap((d) => d.doc_ids));
  const ctx = {
    txns: state.txns, invoices: state.invoices, bills: state.bills, vendors: state.vendors, customers: state.customers,
    currentTxnId: null,
    isSettled: (docId) => settledDocs.has(docId),
    setCurrentTxn: (id) => { ctx.currentTxnId = id; },
    trace: (e) => { if (e.type === 'tool_call') state.counters.tool_calls += 1; events.push({ agent: 'tool', kind: e.type, ...e }); }
  };
  return ctx;
}

export async function runStage({ state, stage, llm }) {
  const events = [];
  const started = Date.now();
  const next = { ...state, stage };

  if (stage === 'normalise') {
    const out = await normalizeStage({ state: next, llm, trace: (e) => events.push(e) });
    next.stage = 'normalise';
    return finish(next, events, out.summary, started);
  }

  if (stage === 'match') {
    const out = matchStage({ state: next, trace: (e) => events.push(e) });
    next.proposals = out.proposed;
    next.queue = out.queue;
    next.stage = 'match';
    return finish(next, [...events, ...out.events], {
      auto_matched: out.proposed.filter((p) => p.kind === 'single').length,
      queued: out.queue.length,
      no_candidate: out.proposed.filter((p) => p.kind === 'none').length
    }, started);
  }

  if (stage === 'investigate') {
    const ctx = makeCtx(next, events);
    const tools = buildTools(ctx);
    const out = await investigateStage({ state: next, queue: next.queue || [], llm, tools, trace: (e) => events.push(e) });
    const converted = [];
    for (const v of out.verdicts) {
      if (v.verdict === 'unknown') converted.push({ txn_id: v.txn_id, doc_ids: [], kind: 'exception', klass: 'unresolved', source: 'investigator', reason: v.reason });
      else if (v.verdict === 'classified') converted.push({ txn_id: v.txn_id, doc_ids: [], kind: 'classified', category: 'bank_charge', source: 'investigator', reason: v.reason });
      else if (v.verdict === 'batch') converted.push({ txn_id: v.txn_id, doc_ids: v.doc_ids, kind: 'batch', source: 'investigator', reason: v.reason });
      else if (v.verdict === 'split') {
        const partner = (out.verdicts.find((x) => x.txn_id === v.txn_id) || {});
        converted.push({ txn_id: v.txn_id, doc_ids: v.doc_ids, kind: 'split', partner_txn: v.partner_txn || null, source: 'investigator', reason: v.reason });
      } else if (v.verdict === 'match') converted.push({ txn_id: v.txn_id, doc_ids: v.doc_ids, kind: 'single', source: 'investigator', reason: v.reason });
      else converted.push({ txn_id: v.txn_id, doc_ids: v.doc_ids || [], kind: 'exception', klass: v.verdict, source: 'investigator', reason: v.reason });
    }
    next.proposals = [...(next.proposals || []), ...converted];
    next.investigation = { investigated: out.investigated, verdicts: out.verdicts };
    next.stage = 'investigate';
    return finish(next, [...events, ...out.events], { investigated: out.investigated, hypothesised: out.verdicts.filter((v) => v.verdict !== 'unknown').length }, started);
  }

  if (stage === 'verify') {
    const out = verifyStage({ state: next, proposals: next.proposals || [] });
    next.decisions = out.decisions;
    next.settled = out.settled;
    next.stage = 'verify';
    return finish(next, [...events, ...out.events], {
      matched: out.decisions.filter((d) => d.status === 'matched').length,
      exceptions: out.decisions.filter((d) => d.status === 'exception').length,
      classified: out.decisions.filter((d) => d.status === 'classified').length,
      vetoed: out.vetoes.length
    }, started);
  }

  if (stage === 'report') {
    next.journal = buildJournal(next);
    next.metrics = scoreRun(next);
    next.close_pack = buildClosePack(next);
    next.stage = 'done';
    return finish(next, events, next.metrics, started);
  }

  throw new Error(`unknown stage ${stage}`);
}

function finish(state, events, summary, started) {
  return { state, events: events.map((e) => ({ ...e, at: nowIso() })), summary: summary || {}, ms: Date.now() - started };
}

export function scoreRun(state) {
  const total = state.txns.length;
  const byStatus = { matched: 0, exception: 0, classified: 0 };
  for (const d of state.decisions) byStatus[d.status] = (byStatus[d.status] || 0) + 1;
  const resolved = byStatus.matched + byStatus.classified;
  const metrics = {
    lines: total,
    matched: byStatus.matched,
    classified: byStatus.classified,
    exceptions: byStatus.exception,
    coverage: Number(((resolved / total) * 100).toFixed(1)),
    vetoes: state.decisions.filter((d) => d.vetoed).length
  };
  if (state.truth) {
    const truth = state.truth.lines;
    let autoCorrect = 0;
    let autoWrong = 0;
    const wrong = [];
    for (const d of state.decisions) {
      if (d.status !== 'matched') continue;
      const t = truth[d.txn_id];
      const expectedMatch = t && ['matched'].includes(t.expected);
      const sameDocs = t && JSON.stringify([...d.doc_ids].sort()) === JSON.stringify([...t.docs].sort());
      if (expectedMatch && sameDocs) autoCorrect += 1;
      else { autoWrong += 1; wrong.push({ txn_id: d.txn_id, docs: d.doc_ids, truth: t && t.docs, klass: t && t.class }); }
    }
    const exceptionLines = Object.entries(truth).filter(([, t]) => t.expected === 'exception');
    const escalated = exceptionLines.filter(([id]) => state.decisions.some((d) => d.txn_id === id && d.status === 'exception'));
    const missed = exceptionLines.filter(([id]) => !escalated.some(([x]) => x === id)).map(([id]) => id);
    metrics.precision = autoCorrect + autoWrong ? Number(((autoCorrect / (autoCorrect + autoWrong)) * 100).toFixed(1)) : null;
    metrics.auto_correct = autoCorrect;
    metrics.auto_wrong = autoWrong;
    metrics.exception_recall = Number(((escalated.length / exceptionLines.length) * 100).toFixed(1));
    metrics.exception_lines = exceptionLines.length;
    metrics.missed_exceptions = missed;
    metrics.wrong_examples = wrong.slice(0, 8);
  }
  return metrics;
}

function buildJournal(state) {
  const lines = [];
  const txnById = new Map(state.txns.map((t) => [t.txn_id, t]));
  const docs = new Map([...state.invoices.map((d) => [d.invoice_no, { ...d, side: 'sales' }]), ...state.bills.map((d) => [d.bill_no, { ...d, side: 'purchase' }])]);
  let n = 0;
  for (const d of state.decisions) {
    const t = txnById.get(d.txn_id);
    const amount = Number(t.debit || t.credit);
    if (d.status === 'matched') {
      const doc = docs.get(d.doc_ids[0]);
      const party = doc ? (doc.customer || doc.vendor) : '';
      n += 1;
      if (doc && doc.side === 'sales') {
        lines.push({ entry: n, date: t.date, account: 'Bank', debit: amount, credit: '', narration: `Receipt from ${party} against ${d.doc_ids.join(' + ')}`, ref: d.txn_id });
        lines.push({ entry: n, date: t.date, account: 'Trade receivables', debit: '', credit: amount, narration: `Receipt from ${party} against ${d.doc_ids.join(' + ')}`, ref: d.txn_id });
      } else {
        lines.push({ entry: n, date: t.date, account: 'Trade payables', debit: amount, credit: '', narration: `Payment to ${party} against ${d.doc_ids.join(' + ')}`, ref: d.txn_id });
        lines.push({ entry: n, date: t.date, account: 'Bank', debit: '', credit: amount, narration: `Payment to ${party} against ${d.doc_ids.join(' + ')}`, ref: d.txn_id });
      }
    } else if (d.status === 'classified') {
      n += 1;
      lines.push({ entry: n, date: t.date, account: 'Bank charges and interest', debit: amount, credit: '', narration: t.narration, ref: d.txn_id });
      lines.push({ entry: n, date: t.date, account: 'Bank', debit: '', credit: amount, narration: t.narration, ref: d.txn_id });
    }
  }
  return lines;
}

export function closePack(state) { return buildClosePack(state); }

function buildClosePack(state) {
  const t = state.txns;
  const totalIn = t.reduce((a, x) => a + Number(x.credit || 0), 0);
  const totalOut = t.reduce((a, x) => a + Number(x.debit || 0), 0);
  const exceptions = state.decisions.filter((d) => d.status === 'exception');
  const m = state.metrics || {};
  const rows = exceptions.map((d) => {
    const txn = state.txns.find((x) => x.txn_id === d.txn_id);
    return `<tr><td>${d.txn_id}</td><td>${txn.date}</td><td>${escapeHtml(txn.narration)}</td><td class="num">${rupees(txn.debit || txn.credit)}</td><td>${d.klass}</td><td>${escapeHtml(d.note || '')}</td></tr>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Close pack — ${state.dataset}</title>
<style>body{font-family:-apple-system,Segoe UI,Inter,sans-serif;margin:40px;color:#111}h1{font-size:22px}h2{font-size:15px;margin-top:32px;text-transform:uppercase;letter-spacing:.08em;color:#555}table{border-collapse:collapse;width:100%;font-size:12.5px}th,td{border-bottom:1px solid #e5e5e5;padding:7px 8px;text-align:left;vertical-align:top}.num{text-align:right;font-variant-numeric:tabular-nums}.k{display:inline-block;margin-right:28px}.k b{display:block;font-size:19px}</style></head><body>
<h1>Month-end close pack — ${state.dataset}</h1>
<p>Generated ${new Date().toLocaleString('en-IN')} by Closebook run <code>${state.run_id}</code>.</p>
<p class="k"><b>${rupees(totalIn)}</b>credits in</p><p class="k"><b>${rupees(totalOut)}</b>debits out</p>
<p class="k"><b>${m.matched || 0}</b>lines matched</p><p class="k"><b>${m.classified || 0}</b>classified</p><p class="k"><b>${m.exceptions || 0}</b>exceptions for review</p>
${m.precision !== null && m.precision !== undefined ? `<p class="k"><b>${m.precision}%</b>verified precision</p>` : ''}
<h2>Exceptions</h2>
<table><thead><tr><th>Txn</th><th>Date</th><th>Narration</th><th class="num">Amount</th><th>Type</th><th>Why it stopped</th></tr></thead><tbody>${rows || '<tr><td colspan="6">None</td></tr>'}</tbody></table>
<h2>Sign-off</h2><p>Prepared by: ____________________ &nbsp;&nbsp; Reviewed by: ____________________ &nbsp;&nbsp; Date: ____________</p>
</body></html>`;
}

function escapeHtml(s) { return String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
