// The tool surface the agents are allowed to touch.
//
// Every tool is read-only and pure over the run's records: no network, no
// writes, no shell. If a capability is not on this list, no agent can reach it.
import { similarity, bestPartyMatch, subsetsSum, extractRefs, daysBetween } from './util.js';
import { config } from './config.js';

const CHARGE_PATTERNS = [
  [/\b(INT\.?PD|INTEREST PAID)\b/i, 'interest_credit'],
  [/\b(GST|CHARGES|CHRG|SMS ALERT|MIN BAL)\b/i, 'bank_charges'],
  [/\bATM\b/i, 'cash_withdrawal'],
  [/\b(CHQ RETURN|RETURN -|INSUFFICIENT)\b/i, 'returned_payment'],
  [/\b(IMPS|NEFT|RTGS) CHARGES\b/i, 'transfer_charges']
];

export function buildTools(ctx) {
  const { txns, invoices, bills, vendors, customers } = ctx;
  const byId = new Map(txns.map((t) => [t.txn_id, t]));
  const docById = new Map([...invoices.map((d) => [d.invoice_no, { ...d, side: 'sales' }]), ...bills.map((d) => [d.bill_no, { ...d, side: 'purchase' }])]);

  const tools = {
    find_documents_by_amount: {
      description: 'List documents whose amount is within a percentage of a value. Use to widen a near-miss amount.',
      args: { amount: 'number', tolerance_pct: 'number', side: 'sales|purchase|any' },
      run: ({ amount, tolerance_pct = 2, side = 'any' }) => {
        const tol = (Number(amount) * Number(tolerance_pct)) / 100;
        return [...docById.values()]
          .filter((d) => (side === 'any' || d.side === side) && Math.abs(Number(d.amount) - Number(amount)) <= tol)
          .slice(0, 12)
          .map((d) => ({ doc: d.invoice_no || d.bill_no, side: d.side, party: d.customer || d.vendor, amount: Number(d.amount), date: d.date }));
      }
    },

    search_party_master: {
      description: 'Search vendor and customer master records for a name fragment or UPI handle. Use before deciding a payee is unknown.',
      args: { text: 'string' },
      run: ({ text }) => {
        const v = bestPartyMatch(text, vendors, 'vendor');
        const c = bestPartyMatch(text, customers, 'customer');
        const hits = [];
        if (v.record && v.score > 0.3) hits.push({ side: 'purchase', name: v.record.vendor, upi: v.record.upi, bank_last4: v.record.bank_last4, score: Number(v.score.toFixed(2)) });
        if (c.record && c.score > 0.3) hits.push({ side: 'sales', name: c.record.customer, upi: c.record.upi, score: Number(c.score.toFixed(2)) });
        return hits;
      }
    },

    find_open_documents: {
      description: 'List documents for one party that no other transaction has settled yet.',
      args: { party: 'string', side: 'sales|purchase' },
      run: ({ party, side }) => {
        const want = /sales|receiv|credit|incoming/i.test(String(side)) ? 'sales' : 'purchase';
        const pool = want === 'sales' ? invoices : bills;
        return pool
          .filter((d) => similarity(party, d.customer || d.vendor) > 0.34 && !ctx.isSettled(d.invoice_no || d.bill_no))
          .slice(0, 12)
          .map((d) => ({ doc: d.invoice_no || d.bill_no, party: d.customer || d.vendor, amount: Number(d.amount), date: d.date }));
      }
    },

    find_batch_documents: {
      description: 'Find up to four open documents from the same party whose amounts add up to one transfer. Use when a single transfer has no single-document match.',
      args: { txn_id: 'string' },
      run: ({ txn_id }) => {
        const t = byId.get(txn_id);
        if (!t) return [];
        const amount = Number(t.debit || t.credit);
        const side = t.credit ? 'sales' : 'purchase';
        const pool = (side === 'sales' ? invoices : bills)
          .filter((d) => !ctx.isSettled(d.invoice_no || d.bill_no))
          .filter((d) => similarity(t.counterparty, d.customer || d.vendor) > 0.3)
          .map((d) => ({ doc: d.invoice_no || d.bill_no, amount: Number(d.amount), date: d.date }));
        return subsetsSum(pool, amount, 4).slice(0, 3).map((set) => ({ docs: set.map((d) => d.doc), total: set.reduce((a, b) => a + b.amount, 0) }));
      }
    },

    find_split_payments: {
      description: 'Find another transaction from the same party that, with this one, settles one document exactly. Use for part payments.',
      args: { txn_id: 'string' },
      run: ({ txn_id }) => {
        const t = byId.get(txn_id);
        if (!t) return [];
        const amount = Number(t.debit || t.credit);
        const pool = t.credit ? invoices : bills;
        const candidates = pool.filter((d) => Number(d.amount) > amount);
        const out = [];
        for (const d of candidates) {
          const partner = txns.find((o) => o.txn_id !== t.txn_id
            && (o.credit ? 'sales' : 'purchase') === (t.credit ? 'sales' : 'purchase')
            && Math.abs(Number(d.amount) - (amount + Number(o.debit || o.credit))) < 1
            && similarity(o.counterparty, t.counterparty) > 0.4);
          if (partner) out.push({ doc: d.invoice_no || d.bill_no, partner_txn: partner.txn_id, partner_amount: Number(partner.debit || partner.credit), document_amount: Number(d.amount) });
        }
        return out.slice(0, 3);
      }
    },

    find_duplicate_payments: {
      description: 'Find other transactions that already paid the same document. Use before recording a second payment.',
      args: { doc_id: 'string' },
      run: ({ doc_id }) => txns
        .filter((t) => t.txn_id !== ctx.currentTxnId)
        .filter((t) => (t.ref === doc_id || String(t.narration).toUpperCase().includes(doc_id)) )
        .map((t) => ({ txn_id: t.txn_id, date: t.date, amount: Number(t.debit || t.credit), settled_by_run: ctx.isSettled(doc_id) }))
        .slice(0, 5)
    },

    check_reference: {
      description: 'Pull document numbers out of the narration and look them up.',
      args: { txn_id: 'string' },
      run: ({ txn_id }) => {
        const t = byId.get(txn_id);
        if (!t) return [];
        return extractRefs(`${t.narration} ${t.ref}`).map((ref) => {
          const d = docById.get(ref);
          return d ? { ref, found: true, amount: Number(d.amount), date: d.date, party: d.customer || d.vendor } : { ref, found: false };
        });
      }
    },

    classify_narration: {
      description: 'Match a narration against bank-charge and interest patterns. Use on lines with no document at all.',
      args: { txn_id: 'string' },
      run: ({ txn_id }) => {
        const t = byId.get(txn_id);
        if (!t) return [];
        const hits = CHARGE_PATTERNS.filter(([re]) => re.test(t.narration)).map(([, label]) => label);
        return hits.length ? [{ category: hits[0], all: hits }] : [];
      }
    },

    document_age: {
      description: 'Days between a document and the payment, and the document amount.',
      args: { doc_id: 'string', txn_id: 'string' },
      run: ({ doc_id, txn_id }) => {
        const d = docById.get(doc_id);
        const t = byId.get(txn_id);
        if (!d || !t) return [];
        return [{ days: daysBetween(d.date, t.date), document_amount: Number(d.amount), payment_amount: Number(t.debit || t.credit), due_date: d.due_date }];
      }
    }
  };

  return {
    setCurrentTxn: (id) => ctx.setCurrentTxn(id),
    list: () => Object.entries(tools).map(([name, t]) => ({ name, description: t.description, args: t.args })),
    call(name, args) {
      const tool = tools[name];
      if (!tool) throw new Error(`tool ${name} is not in the allowlist`);
      const result = tool.run(args || {});
      ctx.trace({ type: 'tool_call', tool: name, args, result_count: Array.isArray(result) ? result.length : 1 });
      return result;
    }
  };
}

export { CHARGE_PATTERNS };
