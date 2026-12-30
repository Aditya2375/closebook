// The bounded tool loop for lines the matcher would not decide alone.
//
// The model picks the next tool calls from the allowlist given the evidence so
// far; it never gets to invent a tool, and it never decides on its own. Its
// verdict is only a proposal that the verifier has to prove.
import { config } from '../config.js';
import { similarity } from '../util.js';

const TOOL_BRIEF = [
  ['find_open_documents', '{party, side}'],
  ['find_batch_documents', '{txn_id}'],
  ['find_split_payments', '{txn_id}'],
  ['find_duplicate_payments', '{doc_id}'],
  ['search_party_master', '{text}'],
  ['classify_narration', '{txn_id}'],
  ['check_reference', '{txn_id}'],
  ['find_documents_by_amount', '{amount, tolerance_pct, side}']
];

function ladder(item) {
  const { txn_id, best } = item;
  const tried = new Set(item.observations.map((o) => o.tool));
  const plan = [
    { tool: 'classify_narration', args: { txn_id } },
    { tool: 'find_batch_documents', args: { txn_id } },
    { tool: 'find_split_payments', args: { txn_id } },
    { tool: 'check_reference', args: { txn_id } },
    { tool: 'search_party_master', args: { text: item.counterparty || '' } },
    { tool: 'find_duplicate_payments', args: { doc_id: best && best.doc } }
  ];
  return plan.filter((a) => !tried.has(a.tool) && (a.tool !== 'find_duplicate_payments' || (best && best.doc)))
    .slice(0, 2)
    .map((a) => ({ txn_id, ...a }));
}

function verdictFromEvidence(item, state) {
  const seen = item.observations;
  const has = (tool) => seen.filter((o) => o.tool === tool);
  const batch = has('find_batch_documents').flatMap((o) => o.result || []).find((r) => (r.docs || []).length >= 2);
  if (batch) return { verdict: 'batch', doc_ids: batch.docs, confidence: 0.72, reason: `one transfer settles ${batch.docs.length} open documents totalling the same amount` };
  const split = has('find_split_payments').flatMap((o) => o.result || [])[0];
  if (split) return { verdict: 'split', doc_ids: [split.doc], partner_txn: split.partner_txn, confidence: 0.72, reason: `part payment; with ${split.partner_txn} it settles ${split.doc}` };
  const dup = has('find_duplicate_payments').flatMap((o) => o.result || []).find((r) => r.settled_by_run);
  if (dup) return { verdict: 'duplicate', doc_ids: item.best && item.best.doc ? [item.best.doc] : [], confidence: 0.8, reason: `this document was already paid by ${dup.txn_id}` };
  const cls = has('classify_narration').flatMap((o) => o.result || [])[0];
  const master = has('search_party_master').flatMap((o) => o.result || []);
  if (cls && (!master.length)) return { verdict: 'classified', doc_ids: [], confidence: 0.9, reason: `bank line of type ${cls.category}, no document expected` };
  const best = item.best || { score: 0, parts: {} };
  const parts = best.parts || {};
  const txn = state.txns.find((t) => t.txn_id === item.txn_id) || {};
  const returns = /CHQ RETURN|RETURN -|INSUFFICIENT/i.test(txn.narration || '');
  if (returns) return { verdict: 'reversal', doc_ids: best.doc ? [best.doc] : [], confidence: 0.85, reason: 'bank returned the earlier credit, so the receipt has to be reversed' };
  if (best.doc && parts.amount === 1 && parts.party >= 0.5 && parts.ref === 1) {
    return { verdict: 'match', doc_ids: [best.doc], confidence: 0.7, reason: 'amount, party and the document number in the narration all agree' };
  }
  if (best.doc && parts.amount === 1 && parts.party >= 0.6 && !has('find_duplicate_payments').flatMap((o) => o.result || []).some((r) => r.settled_by_run)) {
    return { verdict: 'match', doc_ids: [best.doc], confidence: 0.6, reason: 'the only open document of this party for exactly this amount' };
  }
  if (best.doc && parts.ref === 1 && parts.amount >= 0.7 && parts.amount < 1 && parts.party >= 0.5) {
    return { verdict: 'short', doc_ids: [best.doc], confidence: 0.6, reason: 'narration cites the document but the amount is short of it' };
  }
  if (txn.credit && master.some((m) => m.side === 'sales')) {
    return { verdict: 'advance', doc_ids: [], confidence: 0.55, reason: 'money came in from a known customer with no invoice raised yet' };
  }
  return { verdict: 'unknown', doc_ids: [], confidence: 0.4, reason: master.length ? 'payee is in the master but no document fits the amount' : 'no document and no master record fits this line' };
}

export async function investigateStage({ state, queue, llm, tools, trace }) {
  const events = [];
  const items = queue.slice(0, config.investigateQueueCap).map((q) => ({
    txn_id: q.txn_id,
    best: q.best,
    second: q.second,
    observations: [{ tool: 'matcher', result: [q.best, q.second] }],
    counterparty: (state.txns.find((t) => t.txn_id === q.txn_id) || {}).counterparty || ''
  }));

  const txnById = new Map(state.txns.map((t) => [t.txn_id, t]));
  let rounds = 0;
  let modelRounds = 0;

  while (rounds < config.investigatorMaxRounds && items.length) {
    rounds += 1;
    const open = items.filter((i) => !i.done);
    if (!open.length) break;
    let actions = null;
    const modelItems = open.slice(0, config.investigatorModelItems);
    if (llm && rounds === 1 && modelItems.length) {
      try {
        const payload = modelItems.map((i) => {
          const t = txnById.get(i.txn_id);
          return {
            txn_id: i.txn_id,
            date: t.date,
            amount: Number(t.debit || t.credit),
            direction: t.credit ? 'credit into the bank' : 'debit from the bank',
            narration: String(t.narration).slice(0, 120),
            counterparty: t.counterparty,
            seen: i.observations.slice(1).map((o) => `${o.tool}: ${(o.result || []).length} row(s)${o.result && o.result[0] && o.result[0].doc ? ' (' + o.result[0].doc + ')' : ''}`)
          };
        });
        const out = await llm.call({
          label: `investigate_round_${rounds}`,
          system: 'You are the investigator of a reconciliation agent. For each open bank line, choose the next tool calls that would settle it, or choose none when the evidence is already enough. Tools: ' + TOOL_BRIEF.map(([n, a]) => `${n}${a}`).join(', ') + '. Never use a tool that is not listed. Reply JSON only: {"actions":[{"txn_id":"TXN0001","tool":"find_batch_documents","args":{"txn_id":"TXN0001"}}]}',
          user: JSON.stringify({ lines: payload }),
          validate: (j) => { if (!Array.isArray(j.actions)) throw new Error('actions missing'); },
          maxTokens: 4000
        });
        const fromModel = out.actions.filter((a) => TOOL_BRIEF.some(([n]) => n === a.tool) && modelItems.some((m) => m.txn_id === a.txn_id));
        // The model's calls are added on top of the fixed ladder, never in place
        // of it: a line always gets the baseline evidence, and the model decides
        // what else is worth asking.
        actions = [...open.flatMap((i) => ladder(i)), ...fromModel];
        modelRounds += 1;
      } catch (err) {
        events.push({ agent: 'investigator', kind: 'warning', text: `model unavailable in round ${rounds}, falling back to the fixed ladder (${String(err.message).slice(0, 100)})` });
      }
    }

    if (!actions) {
      actions = open.flatMap((i) => ladder(i));
      if (!actions.length) break;
    }

    const byTxn = new Map();
    for (const a of actions) {
      const list = byTxn.get(a.txn_id) || [];
      if (list.length < config.investigatorToolsPerRound + 1) list.push(a);
      byTxn.set(a.txn_id, list);
    }

    let executed = 0;
    for (const item of open) {
      const list = byTxn.get(item.txn_id) || [];
      if (!list.length) { item.done = true; continue; }
      for (const a of list) {
        tools.setCurrentTxn(item.txn_id);
        try {
          const result = tools.call(a.tool, a.args);
          item.observations.push({ tool: a.tool, args: a.args, result });
          executed += 1;
        } catch (err) {
          item.observations.push({ tool: a.tool, args: a.args, error: String(err.message).slice(0, 120) });
        }
      }
      if (item.observations.length >= 7) item.done = true;
    }
    events.push({ agent: 'investigator', kind: 'note', text: `round ${rounds}: ${executed} tool calls across ${open.length} open lines${modelRounds === rounds ? ' (chosen by the model)' : ' (fixed ladder)'}` });
  }

  const verdicts = [];
  for (const item of items) verdicts.push({ txn_id: item.txn_id, ...verdictFromEvidence(item, state), steps: item.observations.length });
  events.push({ agent: 'investigator', kind: 'note', text: `resolved ${verdicts.filter((v) => v.verdict !== 'unknown').length} of ${items.length} investigated lines with a hypothesis` });
  return { events, verdicts, investigated: items.length };
}
