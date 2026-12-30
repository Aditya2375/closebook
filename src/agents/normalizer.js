// Turns raw bank narrations into structured fields.
// The rule parser handles the well-formed majority; only the lines it cannot
// read with confidence are sent to the model, in one batch per run.
import { similarity, bestPartyMatch } from '../util.js';

const CHANNELS = [/^UPI/i, /^NEFT/i, /^IMPS/i, /^RTGS/i, /^CHQ/i, /^CASH/i, /^SB /i, /^ATM/i];

export function ruleParse(narration) {
  const text = String(narration || '');
  const channel = CHANNELS.map((re) => (text.match(re) || [])[0]).find(Boolean) || 'OTHER';
  const upper = text.toUpperCase();
  const cleaned = upper
    .replace(/^(UPI|NEFT|IMPS|RTGS|CHQ|CASH DEP|SB|ATM)[^A-Z]*/i, '')
    .replace(/\b(CR|DR|P2A|P2M)\b/g, ' ')
    .replace(/\b(YESB|HDFC|ICIC|AXIS|SBIN|PAYTM|OKAXIS|OKHDFCBANK|OKICICI|YBL|AXL|CLEARING|INV|BILL)\b/g, ' ')
    .replace(/[0-9]{6,}/g, ' ')
    .replace(/[^A-Za-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = cleaned.split(' ').filter((w) => w.length > 2 && !/^\d+$/.test(w));
  const counterparty = words.slice(0, 5).join(' ');
  const upi = (text.match(/[a-z0-9.\-_]+@[a-z]+/i) || [])[0] || '';
  const reference = (text.match(/\b(INV|BILL)[-\s/]?(\d{3,6})\b/i) || [])[0] || '';
  const confidence = (words.length >= 2 && counterparty.length > 5 ? 0.8 : 0.35) + (upi ? 0.1 : 0) + (reference ? 0.1 : 0);
  return { channel, counterparty, upi, reference, confidence: Math.min(1, confidence) };
}

export async function normalizeStage({ state, llm, trace }) {
  const events = [];
  const weak = [];
  for (const t of state.txns) {
    const parsed = ruleParse(t.narration);
    Object.assign(t, {
      channel: parsed.channel,
      counterparty: parsed.counterparty,
      upi: parsed.upi,
      reference: parsed.reference,
      parse_source: 'rule',
      parse_confidence: Number(parsed.confidence.toFixed(2))
    });
    if (parsed.confidence < 0.75) weak.push(t);
  }

  const learned = state.learned_aliases || {};
  let fromModel = 0;
  if (weak.length && llm) {
    const batch = weak.slice(0, 24);
    const payload = batch.map((t) => ({ txn_id: t.txn_id, narration: t.narration }));
    try {
      const out = await llm.call({
        label: 'normalise_narrations',
        system: 'You normalise Indian bank statement narrations for a reconciliation agent. For each line return the counterparty name in title case, the payment channel, and any invoice or bill number present. Never invent a document number. Reply as JSON: {"items":[{"txn_id":"TXN0001","counterparty":"Sunrise Traders","channel":"NEFT","reference":"INV-4471","confidence":0.0}]}',
        user: JSON.stringify({ lines: payload }),
        validate: (j) => { if (!Array.isArray(j.items)) throw new Error('items missing'); },
        maxTokens: 2500
      });
      for (const item of out.items) {
        const t = state.txns.find((x) => x.txn_id === item.txn_id);
        if (!t) continue;
        if (item.counterparty && String(item.counterparty).trim().length > 2) t.counterparty = String(item.counterparty).trim();
        if (item.channel) t.channel = String(item.channel).toUpperCase().slice(0, 12);
        if (item.reference && /^(INV|BILL)/i.test(String(item.reference))) t.reference = String(item.reference).toUpperCase();
        t.parse_source = 'model';
        t.parse_confidence = Number(item.confidence) || 0.6;
        fromModel += 1;
      }
      events.push({ agent: 'normaliser', kind: 'note', text: `model read ${fromModel} narrations the rule parser could not settle` });
    } catch (err) {
      events.push({ agent: 'normaliser', kind: 'warning', text: `model unavailable, kept rule parse for ${batch.length} lines (${String(err.message).slice(0, 120)})` });
    }
  }

  // Learned aliases from earlier human resolutions win over both parsers.
  let applied = 0;
  for (const t of state.txns) {
    const key = Object.keys(learned).find((k) => similarity(t.counterparty, k) > 0.7);
    if (key) { t.counterparty = learned[key]; t.parse_source = 'ledger'; applied += 1; }
  }
  if (applied) events.push({ agent: 'normaliser', kind: 'note', text: `applied ${applied} aliases from the decisions ledger` });

  return {
    events,
    summary: {
      rule_parsed: state.txns.length - weak.length,
      model_parsed: fromModel,
      ledger_aliases: applied,
      low_confidence: state.txns.filter((t) => t.parse_confidence < 0.6).length
    }
  };
}

export function masterCheck(state, party) {
  const v = bestPartyMatch(party, state.vendors, 'vendor');
  const c = bestPartyMatch(party, state.customers, 'customer');
  return { vendor: v, customer: c };
}
