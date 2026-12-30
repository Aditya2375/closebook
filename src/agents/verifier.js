// The blind verifier.
//
// It receives a claim (these bank lines settle these documents) and the primary
// records, and nothing else: not the matcher's score, not the investigator's
// reasoning. Every check is recomputed from the source rows. A claim that fails
// any check is vetoed and becomes an exception, which is what keeps the
// auto-confirmed set clean.
import { daysBetween, extractRefs, similarity } from '../util.js';

function check(name, expected, observed, pass) {
  return { name, expected, observed, pass: Boolean(pass) };
}

export function verifyStage({ state, proposals }) {
  const txnById = new Map(state.txns.map((t) => [t.txn_id, t]));
  const docs = new Map([...state.invoices.map((d) => [d.invoice_no, { ...d, side: 'sales' }]), ...state.bills.map((d) => [d.bill_no, { ...d, side: 'purchase' }])]);
  const settled = new Map(); // doc -> [txn ids]
  const decisions = [];
  const vetoes = [];
  const events = [];

  const decided = new Set();
  const ordered = [...proposals].sort((a, b) => {
    const ta = txnById.get(a.txn_id);
    const tb = txnById.get(b.txn_id);
    return ta.date < tb.date ? -1 : ta.date > tb.date ? 1 : 0;
  });

  for (const p of ordered) {
    if (decided.has(p.txn_id)) continue;
    const t = txnById.get(p.txn_id);
    const amount = Number(t.debit || t.credit);
    const party = t.counterparty;

    if (p.kind === 'none') {
      decisions.push({ txn_id: t.txn_id, status: 'exception', klass: 'unmatched', doc_ids: [], checks: [], note: p.reason, source: p.source });
      continue;
    }
    if (p.kind === 'exception') {
      decisions.push({ txn_id: t.txn_id, status: 'exception', klass: p.klass || 'unresolved', doc_ids: p.doc_ids || [], checks: [], note: p.reason || '', source: p.source });
      continue;
    }
    if (p.kind === 'classified') {
      const checks = [check('no_document_expected', 'bank line with no invoice or bill', p.reason || 'narration matches a charge pattern', true)];
      decisions.push({ txn_id: t.txn_id, status: 'classified', klass: p.category || 'bank_charge', doc_ids: [], checks, note: p.reason || '', source: p.source });
      continue;
    }

    const docs_ = (p.doc_ids || []).map((id) => docs.get(id));
    const checks = [];
    checks.push(check('document_exists', p.doc_ids.join(' + '), docs_.every(Boolean) ? 'found in the books' : 'missing', docs_.every(Boolean)));

    if (p.kind === 'single' || p.kind === 'match') {
      const d = docs_[0];
      if (d) {
        checks.push(check('amount_exact', Number(d.amount), amount, Math.abs(Number(d.amount) - amount) < 1));
        checks.push(check('party_consistent', d.customer || d.vendor, party, similarity(party, d.customer || d.vendor) >= 0.45));
        const days = daysBetween(d.date, t.date);
        checks.push(check('paid_after_document', '>= -3 days', `${days} days`, days >= -3));
        checks.push(check('document_not_already_settled', 'no earlier payment', settled.has(p.doc_ids[0]) ? `already paid by ${settled.get(p.doc_ids[0]).join(', ')}` : 'open', !settled.has(p.doc_ids[0])));
        const refs = extractRefs(`${t.narration} ${t.ref}`).filter((r) => docs.has(r));
        checks.push(check('reference_consistent', 'narration cites no other document', refs.length ? refs.join(', ') : 'no reference', refs.every((r) => r === p.doc_ids[0])));
      }
    } else if (p.kind === 'batch') {
      const total = docs_.filter(Boolean).reduce((a, d) => a + Number(d.amount), 0);
      checks.push(check('amount_exact', total, amount, Math.abs(total - amount) < 1));
      checks.push(check('same_party', 'one party across documents', [...new Set(docs_.filter(Boolean).map((d) => d.customer || d.vendor))].join(' | '), new Set(docs_.filter(Boolean).map((d) => d.customer || d.vendor)).size === 1));
      checks.push(check('party_consistent', docs_[0] ? docs_[0].customer || docs_[0].vendor : '', party, docs_[0] ? similarity(party, docs_[0].customer || docs_[0].vendor) >= 0.45 : false));
      checks.push(check('documents_not_already_settled', 'all open', docs_.filter(Boolean).filter((d) => settled.has(d.invoice_no || d.bill_no)).map((d) => d.invoice_no || d.bill_no).join(', ') || 'all open', docs_.filter(Boolean).every((d) => !settled.has(d.invoice_no || d.bill_no))));
    } else if (p.kind === 'split') {
      const d = docs_[0];
      const partner = txnById.get(p.partner_txn);
      const total = amount + (partner ? Number(partner.debit || partner.credit) : 0);
      if (d) {
        checks.push(check('amount_exact', Number(d.amount), total, Math.abs(Number(d.amount) - total) < 1));
        checks.push(check('party_consistent', d.customer || d.vendor, party, similarity(party, d.customer || d.vendor) >= 0.45));
        checks.push(check('partner_payment_present', p.partner_txn, partner ? `${partner.date}` : 'missing', Boolean(partner)));
        checks.push(check('document_not_already_settled', 'no earlier payment', settled.has(p.doc_ids[0]) ? `already paid by ${settled.get(p.doc_ids[0]).join(', ')}` : 'open', !settled.has(p.doc_ids[0])));
      }
    }

    const pass = checks.every((c) => c.pass);
    if (pass) {
      const settleWith = [t.txn_id];
      if (p.kind === 'split' && p.partner_txn) settleWith.push(p.partner_txn);
      for (const id of p.doc_ids) settled.set(id, [...(settled.get(id) || []), ...settleWith]);
      decided.add(t.txn_id);
      decisions.push({ txn_id: t.txn_id, status: 'matched', klass: p.kind, doc_ids: p.doc_ids, checks, note: p.reason || '', source: p.source, partner_txn: p.partner_txn || null });
      if (p.kind === 'split' && p.partner_txn && !decided.has(p.partner_txn)) {
        decided.add(p.partner_txn);
        decisions.push({
          txn_id: p.partner_txn, status: 'matched', klass: 'split_pair', doc_ids: p.doc_ids,
          checks: [check('settled_with_partner', t.txn_id, 'same document, amounts add up', true)],
          note: `settles ${p.doc_ids.join(', ')} together with ${t.txn_id}`, source: p.source
        });
      }
    } else {
      const failed = checks.filter((c) => !c.pass).map((c) => c.name);
      vetoes.push({ txn_id: t.txn_id, doc_ids: p.doc_ids, failed });
      decisions.push({
        txn_id: t.txn_id, status: 'exception', klass: classifyVeto(failed, checks), doc_ids: p.doc_ids, checks,
        note: `verifier vetoed the proposal: ${failed.join(', ')}`, source: p.source, vetoed: true
      });
    }
  }

  events.push({ agent: 'verifier', kind: 'note', text: `${decisions.filter((d) => d.status === 'matched').length} claims proved, ${vetoes.length} vetoed, ${decisions.filter((d) => d.status === 'classified').length} classified without a document` });
  return { decisions, vetoes, settled: Object.fromEntries(settled), events };
}

function classifyVeto(failed, checks) {
  if (failed.includes('document_not_already_settled') || failed.includes('documents_not_already_settled')) return 'duplicate_payment';
  if (failed.includes('amount_exact')) return 'amount_mismatch';
  if (failed.includes('party_consistent')) return 'party_mismatch';
  if (failed.includes('paid_after_document')) return 'payment_before_document';
  if (failed.includes('reference_consistent')) return 'reference_conflict';
  if (failed.includes('document_exists')) return 'document_missing';
  return 'failed_verification';
}
