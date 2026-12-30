// Deterministic candidate generation and scoring.
// The matcher is allowed to propose a match on its own only above a high score
// and only when the runner-up is clearly behind. Everything else is queued.
import { similarity, daysBetween, extractRefs } from '../util.js';
import { config } from '../config.js';
import { CHARGE_PATTERNS } from '../tools.js';

const W = { amount: 0.45, party: 0.3, date: 0.15, ref: 0.1 };

function amountScore(payment, docAmount) {
  const diff = Math.abs(payment - docAmount);
  if (diff < 1) return 1;
  const pct = diff / docAmount;
  if (pct <= 0.005) return 0.92;
  if (pct <= config.amountTolerancePct / 100) return 0.7;
  return 0;
}

function dateScore(docDate, txnDate) {
  const days = daysBetween(docDate, txnDate);
  if (days < -3) return 0.1;
  if (days <= 10) return 1;
  if (days <= 25) return 0.85;
  if (days <= config.dateWindowDays) return 0.6;
  return 0.25;
}

export function scoreCandidate(t, doc) {
  const payment = Number(t.debit || t.credit);
  const docAmount = Number(doc.amount);
  const party = similarity(t.counterparty, doc.customer || doc.vendor);
  const refs = extractRefs(`${t.narration} ${t.ref}`);
  const docId = doc.invoice_no || doc.bill_no;
  const ref = refs.includes(docId) ? 1 : 0;
  const parts = {
    amount: amountScore(payment, docAmount),
    party,
    date: dateScore(doc.date, t.date),
    ref
  };
  const score = parts.amount * W.amount + parts.party * W.party + parts.date * W.date + parts.ref * W.ref;
  return { doc: docId, score: Number(score.toFixed(3)), parts };
}

export function matchStage({ state, trace }) {
  const events = [];
  const queue = [];
  const settled = new Map();
  const proposed = [];

  for (const t of state.txns) {
    const side = t.credit ? 'sales' : 'purchase';
    const pool = side === 'sales' ? state.invoices : state.bills;
    const ranked = pool.map((d) => scoreCandidate(t, d)).sort((a, b) => b.score - a.score);
    const best = ranked[0] || { score: 0, doc: null, parts: {} };
    const second = ranked[1] || { score: 0 };
    const gap = best.score - second.score;
    const docFree = best.doc && !settled.has(best.doc);

    if (best.score >= config.autoMatchThreshold && gap >= config.ambiguousGap && docFree) {
      settled.set(best.doc, [t.txn_id]);
      proposed.push({ txn_id: t.txn_id, doc_ids: [best.doc], kind: 'single', source: 'matcher', score: best.score, reason: `amount and party line up with ${best.doc}` });
    } else if (best.score >= config.investigateFloor || (docFree && best.score >= 0.5)) {
      queue.push({ txn_id: t.txn_id, best: { doc: best.doc, score: best.score, parts: best.parts }, second: { doc: second.doc || null, score: second.score } });
    } else {
      const charge = extractRefs(`${t.narration} ${t.ref}`).length ? null : CHARGE_PATTERNS.find(([re]) => re.test(t.narration));
      if (charge) {
        proposed.push({ txn_id: t.txn_id, doc_ids: [], kind: 'classified', category: charge[1], source: 'matcher', score: 0, reason: `narration matches the ${charge[1]} pattern, no document expected` });
      } else {
        queue.push({ txn_id: t.txn_id, best: { doc: best.doc, score: best.score, parts: best.parts }, second: { doc: second.doc || null, score: second.score }, orphan: true });
      }
    }
  }

  events.push({ agent: 'matcher', kind: 'note', text: `${proposed.filter((p) => p.kind === 'single').length} lines matched outright, ${queue.length} queued for investigation, ${proposed.filter((p) => p.kind === 'none').length} with no candidate` });
  return { events, proposed, queue, settled };
}
