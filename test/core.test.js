import test from 'node:test';
import assert from 'node:assert/strict';
import { subsetsSum, similarity, extractRefs, parseCsv } from '../src/util.js';
import { scoreCandidate } from '../src/agents/matcher.js';
import { verifyStage } from '../src/agents/verifier.js';
import { ruleParse } from '../src/agents/normalizer.js';
import { createRun, runStage, STAGES } from '../src/pipeline.js';
import path from 'node:path';

const datasetDir = path.join(process.cwd(), 'data', 'ledgerworks-nov-2026');

test('csv parsing keeps quoted commas', () => {
  const rows = parseCsv('a,b\n"1,000",x\n');
  assert.equal(rows[0].a, '1,000');
});

test('subset search finds a batch of three bills', () => {
  const items = [{ amount: 100 }, { amount: 250 }, { amount: 75 }, { amount: 10 }];
  const found = subsetsSum(items, 425, 4);
  assert.equal(found[0].length, 3);
});

test('similarity survives a truncated bank name', () => {
  assert.ok(similarity('KAVERI LOGISTI', 'Kaveri Logistics') > 0.9);
  assert.ok(similarity('RAJESH KUMAR SINGH', 'Kaveri Logistics') < 0.3);
});

test('narration parser pulls the document number out', () => {
  const parsed = ruleParse('NEFT CR-HDFC0001234-SUNRISE TRADERS/INV-4471');
  assert.equal(parsed.reference, 'INV-4471');
  assert.ok(parsed.counterparty.includes('SUNRISE'));
  assert.deepEqual(extractRefs('CHQ 1 CLEARING - X/BILL-7788'), ['BILL-7788']);
});

test('an exact payment to a clear party scores above the auto threshold', () => {
  const doc = { invoice_no: 'INV-4101', customer: 'Trident Stationers', amount: 15020, date: '2026-11-03' };
  const txn = { txn_id: 'T1', date: '2026-11-05', debit: 0, credit: 15020, counterparty: 'TRIDENT STATIONERS', narration: 'UPI/CR/1/TRIDENT STATIONERS/INV-4101', ref: 'INV-4101' };
  assert.ok(scoreCandidate(txn, doc).score > 0.9);
});

test('a payment that is short by two percent does not score as a match', () => {
  const doc = { invoice_no: 'INV-2', customer: 'Chetan Hardware', amount: 100000, date: '2026-11-03' };
  const txn = { txn_id: 'T2', date: '2026-11-05', debit: 0, credit: 98000, counterparty: 'CHETAN HARDWARE', narration: 'NEFT/INV-2', ref: 'INV-2' };
  assert.ok(scoreCandidate(txn, doc).score < 0.9);
});

test('the verifier vetoes a second payment for a document already settled', () => {
  const state = {
    txns: [
      { txn_id: 'A', date: '2026-11-02', debit: 500, credit: 0, counterparty: 'Sunrise Traders', narration: 'NEFT BILL-9', ref: 'BILL-9' },
      { txn_id: 'B', date: '2026-11-06', debit: 500, credit: 0, counterparty: 'Sunrise Traders', narration: 'NEFT BILL-9 again', ref: 'BILL-9' }
    ],
    invoices: [],
    bills: [{ bill_no: 'BILL-9', vendor: 'Sunrise Traders Pvt Ltd', amount: 500, date: '2026-11-01' }]
  };
  const out = verifyStage({ state, proposals: [
    { txn_id: 'A', doc_ids: ['BILL-9'], kind: 'single', source: 'matcher' },
    { txn_id: 'B', doc_ids: ['BILL-9'], kind: 'single', source: 'matcher' }
  ] });
  assert.equal(out.decisions[0].status, 'matched');
  assert.equal(out.decisions[1].status, 'exception');
  assert.equal(out.decisions[1].klass, 'duplicate_payment');
});

test('the verifier vetoes a claim where the amount does not match the document', () => {
  const state = {
    txns: [{ txn_id: 'A', date: '2026-11-02', debit: 0, credit: 900, counterparty: 'Sunrise Traders', narration: 'NEFT INV-1', ref: 'INV-1' }],
    invoices: [{ invoice_no: 'INV-1', customer: 'Sunrise Traders Pvt Ltd', amount: 1000, date: '2026-11-01' }],
    bills: []
  };
  const out = verifyStage({ state, proposals: [{ txn_id: 'A', doc_ids: ['INV-1'], kind: 'single', source: 'matcher' }] });
  assert.equal(out.decisions[0].status, 'exception');
  assert.equal(out.decisions[0].klass, 'amount_mismatch');
});

test('a split settlement is accepted once and both lines are recorded', () => {
  const state = {
    txns: [
      { txn_id: 'A', date: '2026-11-04', debit: 0, credit: 400, counterparty: 'Trident Stationers', narration: 'NEFT INV-5', ref: 'INV-5' },
      { txn_id: 'B', date: '2026-11-07', debit: 0, credit: 600, counterparty: 'Trident Stationers', narration: 'UPI INV-5', ref: 'INV-5' }
    ],
    invoices: [{ invoice_no: 'INV-5', customer: 'Trident Stationers', amount: 1000, date: '2026-11-02' }],
    bills: []
  };
  const out = verifyStage({ state, proposals: [
    { txn_id: 'A', doc_ids: ['INV-5'], kind: 'split', partner_txn: 'B', source: 'investigator' },
    { txn_id: 'B', doc_ids: ['INV-5'], kind: 'split', partner_txn: 'A', source: 'investigator' }
  ] });
  assert.equal(out.decisions.filter((d) => d.status === 'matched').length, 2);
});

test('a full run closes the shipped ledger without a wrong match', async () => {
  let state = createRun({ datasetDir });
  for (const stage of STAGES) {
    const out = await runStage({ state, stage, llm: null });
    state = out.state;
  }
  const m = state.metrics;
  assert.equal(m.precision, 100, 'every auto-confirmed line must settle the labelled documents');
  assert.ok(m.coverage > 90, `coverage was ${m.coverage}`);
  assert.equal(m.exception_recall, 100, 'every planted problem must be escalated');
  assert.ok(state.journal.length > 400, 'journal entries are written for the matched lines');
});
