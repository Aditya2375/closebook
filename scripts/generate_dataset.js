// Generates a deterministic synthetic month of books for a small trading business.
// Everything is fake, but the shapes are real: UPI/NEFT/IMPS narrations, GSTINs,
// short payments, batch settlements, duplicates and a bounced cheque.
import fs from 'node:fs';
import path from 'node:path';

const SEED = 20261201;
let s = SEED;
function rnd() { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
function pick(a) { return a[Math.floor(rnd() * a.length)]; }
function int(min, max) { return Math.floor(min + rnd() * (max - min + 1)); }
function money(min, max) { return Math.round(int(min, max) / 10) * 10; }
function pad(n, w = 2) { return String(n).padStart(w, '0'); }
function dstr(d) { return `2026-11-${pad(d)}`; }
function gstin(seed) { return `29ABCDE${pad(seed, 4)}F1Z${pad((seed * 7) % 10)}`; }

const VENDORS = [
  ['Sunrise Traders Pvt Ltd', 'SUNRISE TRADERS', 'sunrise@ybl'],
  ['Brightline Packaging', 'BRIGHTLINE PACKAGING', 'brightline@okhdfcbank'],
  ['Metro Papers', 'METRO PAPERS', 'metropapers@paytm'],
  ['Nandini Dairy Supply', 'NANDINI DAIRY', 'nandini@ybl'],
  ['Vega Print Works', 'VEGA PRINT', 'vegaprint@axl'],
  ['Kaveri Logistics', 'KAVERI LOGISTICS', 'kaveri@icici'],
  ['Anand Electricals', 'ANAND ELECTRICALS', 'anandelec@ybl'],
  ['Greenleaf Stationers', 'GREENLEAF STATIONERS', 'greenleaf@okaxis'],
  ['Sri Balaji Plastics', 'SRI BALAJI PLASTICS', 'sribalaji@ybl'],
  ['Orbit Software Services', 'ORBIT SOFTWARE', 'orbit@okicici'],
  ['Precision Tools Bangalore', 'PRECISION TOOLS', 'precision@ybl'],
  ['Hindustan Freight Carriers', 'HINDUSTAN FREIGHT', 'hfc@paytm']
];

const CUSTOMERS = [
  ['Ravi Kirana Store', 'RAVI KIRANA', 'ravikirana@ybl'],
  ['Sunita Enterprises', 'SUNITA ENTERPRISES', 'sunitaent@okaxis'],
  ['Adarsh General Stores', 'ADARSH STORES', 'adarsh@paytm'],
  ['Nakshatra Retail', 'NAKSHATRA RETAIL', 'nakshatra@ybl'],
  ['Kumar Provision Mart', 'KUMAR PROVISION', 'kumarmart@okhdfcbank'],
  ['Vidya Book House', 'VIDYA BOOK HOUSE', 'vidyabooks@ybl'],
  ['Shree Ganesh Traders', 'SHREE GANESH', 'shreeganesh@okicici'],
  ['Pooja Gift Centre', 'POOJA GIFT', 'poojagift@ybl'],
  ['Trident Stationers', 'TRIDENT STATIONERS', 'trident@axl'],
  ['Mahalaxmi Stores', 'MAHALAXMI STORES', 'mahalaxmi@ybl'],
  ['Ananya Home Needs', 'ANANYA HOME', 'ananya@paytm'],
  ['Bluebell Supermart', 'BLUEBELL SUPERMART', 'bluebell@ybl'],
  ['Chetan Hardware', 'CHETAN HARDWARE', 'chetanhw@okaxis'],
  ['Deepa Traders', 'DEEPA TRADERS', 'deepa@ybl'],
  ['Elite Office Supplies', 'ELITE OFFICE', 'eliteoffice@okicici'],
  ['Falcon Distributors', 'FALCON DISTRIBUTORS', 'falcon@ybl']
];

// Narration builders: the bank gives us messy strings, not structured data.
function narr({ dir, party, ref, channel, messy }) {
  const upi = party[2];
  const name = messy === 1 ? party[1].toLowerCase() : messy === 2 ? party[1].slice(0, 14) : party[1];
  const refBit = ref ? (messy === 3 ? ` ${ref}` : messy === 4 ? `-${ref}` : `/${ref}`) : '';
  const body = {
    UPI: `UPI/${dir === 'CR' ? 'CR' : 'DR'}/${int(100000000000, 999999999999)}/${name}${refBit}/${pick(['YESB', 'HDFC', 'ICIC', 'AXIS'])}/${upi}`,
    NEFT: `NEFT ${dir}-${pick(['HDFC0001234', 'ICIC0000456', 'SBIN0009876'])}-${name}${refBit}`,
    IMPS: `IMPS/${pick(['P2A', 'P2M'])}/${int(100000000000, 999999999999)}/${name}${refBit}/${pick(['YESB', 'AXIS'])}`,
    RTGS: `RTGS-${dir}-${pick(['HDFC0001234', 'ICIC0000456'])}-${name}${refBit}`,
    CHQ: `CHQ ${int(440000, 449999)} CLEARING - ${name}${refBit}`,
    CASH: `CASH DEP ${name}${refBit}`
  }[channel];
  return messy === 5 ? body.toUpperCase().replace(/\//g, ' ') : body;
}

const invoices = [];
const bills = [];
const txns = [];
const truth = {};
let invNo = 4100;
let billNo = 7700;
let txnNo = 0;

function txn(o) {
  txnNo += 1;
  const id = `TXN${pad(txnNo, 4)}`;
  txns.push({
    txn_id: id, date: dstr(o.day), value_date: dstr(o.day),
    narration: o.narration, ref: o.ref || '', debit: o.debit || '', credit: o.credit || ''
  });
  truth[id] = { expected: o.expected, docs: o.docs || [], class: o.klass, note: o.note || '' };
  return id;
}

// --- Sales invoices -------------------------------------------------------
const salesPlan = [];
for (let i = 0; i < 142; i += 1) {
  const day = int(1, 27);
  const cust = pick(CUSTOMERS);
  invNo += 1;
  const amount = money(8000, 240000);
  invoices.push({ invoice_no: `INV-${invNo}`, date: dstr(day), customer: cust[0], gstin: gstin(invNo % 900 + 100), amount, due_date: dstr(Math.min(30, day + int(7, 21))) });
  salesPlan.push({ day, cust, amount, invoice_no: `INV-${invNo}` });
}

// --- Purchase bills -------------------------------------------------------
const billsPlan = [];
for (let i = 0; i < 112; i += 1) {
  const day = int(1, 26);
  const vend = pick(VENDORS);
  billNo += 1;
  const amount = money(4500, 190000);
  bills.push({ bill_no: `BILL-${billNo}`, date: dstr(day), vendor: vend[0], gstin: gstin((billNo * 3) % 900 + 100), amount, due_date: dstr(Math.min(30, day + int(5, 20))) });
  billsPlan.push({ day, vend, amount, bill_no: `BILL-${billNo}` });
}

// --- Bank activity -------------------------------------------------------
// 1. Settled sales invoices (single credit, exact amount, 1-5 days later).
const paidSales = new Set();
const paidBills = new Set();
let salesIdx = 0;
for (const sp of salesPlan) {
  const roll = rnd();
  if (salesIdx % 23 === 7) { salesIdx += 1; continue; } // leaves some invoices open on purpose
  salesIdx += 1;
  if (roll < 0.14) continue; // still open at month end
  const payDay = Math.min(30, sp.day + int(1, 6));
  const messy = rnd() < 0.22 ? int(1, 5) : 0;
  const channel = pick(['UPI', 'NEFT', 'IMPS', 'RTGS', 'CHQ', 'CASH']);
  const ref = rnd() < 0.55 ? sp.invoice_no : '';
  txn({ day: payDay, narration: narr({ dir: 'CR', party: sp.cust, ref, channel, messy }), ref, credit: sp.amount, expected: 'matched', docs: [sp.invoice_no], klass: 'sale_settled' });
  paidSales.add(sp.invoice_no);
}

// 2. Paid bills (single debit).
for (const bp of billsPlan) {
  const roll = rnd();
  if (roll < 0.16) continue;
  const payDay = Math.min(30, bp.day + int(1, 8));
  const messy = rnd() < 0.2 ? int(1, 5) : 0;
  const channel = pick(['UPI', 'NEFT', 'IMPS', 'RTGS', 'CHQ']);
  const ref = rnd() < 0.5 ? bp.bill_no : '';
  txn({ day: payDay, narration: narr({ dir: 'DR', party: bp.vend, ref, channel, messy }), ref, debit: bp.amount, expected: 'matched', docs: [bp.bill_no], klass: 'bill_paid' });
  paidBills.add(bp.bill_no);
}

const openSales = salesPlan.filter((p) => !paidSales.has(p.invoice_no) && p.day <= 22);
const openBills = billsPlan.filter((b) => !paidBills.has(b.bill_no) && b.day <= 20);

// 3. Split settlements: two credits summing to one invoice.
for (let i = 0; i < 5; i += 1) {
  const sp = openSales[(i * 7 + 2) % openSales.length];
  if (!sp || paidSales.has(sp.invoice_no)) continue;
  paidSales.add(sp.invoice_no);
  const first = Math.round(sp.amount * (0.4 + rnd() * 0.2));
  const second = sp.amount - first;
  txn({ day: Math.min(30, sp.day + 2), narration: narr({ dir: 'CR', party: sp.cust, ref: sp.invoice_no, channel: 'NEFT', messy: 0 }), ref: sp.invoice_no, credit: first, expected: 'matched', docs: [sp.invoice_no], klass: 'split_payment', note: 'part payment, balance later' });
  txn({ day: Math.min(30, sp.day + 5), narration: narr({ dir: 'CR', party: sp.cust, ref: sp.invoice_no, channel: 'UPI', messy: 1 }), ref: sp.invoice_no, credit: second, expected: 'matched', docs: [sp.invoice_no], klass: 'split_payment', note: 'balance payment' });
}

// 4. Batch payments: one transfer covering three bills from the same vendor.
for (let i = 0; i < 2; i += 1) {
  const vend = VENDORS[(i * 5 + 1) % VENDORS.length];
  const group = [];
  for (let k = 0; k < 3; k += 1) {
    billNo += 1;
    const amount = money(9000, 60000);
    bills.push({ bill_no: `BILL-${billNo}`, date: dstr(5 + k * 2), vendor: vend[0], gstin: gstin((billNo * 3) % 900 + 100), amount, due_date: dstr(20 + k) });
    group.push({ vend, amount, bill_no: `BILL-${billNo}`, day: 5 + k * 2 });
    paidBills.add(`BILL-${billNo}`);
  }
  const total = group.reduce((a, b) => a + b.amount, 0);
  txn({ day: 16 + i, narration: narr({ dir: 'DR', party: vend, ref: 'BATCH', channel: 'RTGS', messy: 0 }), ref: 'BATCH', debit: total, expected: 'matched', docs: group.map((g) => g.bill_no), klass: 'batch_payment', note: 'one transfer, three bills' });
}

// 5. Duplicate payment: a bill already paid once gets paid again four days later.
for (let i = 0; i < 2; i += 1) {
  const bp = billsPlan.filter((b) => paidBills.has(b.bill_no))[(i * 11 + 3) % Math.max(1, billsPlan.filter((b) => paidBills.has(b.bill_no)).length)];
  if (!bp) continue;
  txn({ day: Math.min(30, bp.day + 9), narration: narr({ dir: 'DR', party: bp.vend, ref: bp.bill_no, channel: 'IMPS', messy: 2 }), ref: bp.bill_no, debit: bp.amount, expected: 'exception', docs: [bp.bill_no], klass: 'duplicate_payment', note: 'same bill, second transfer' });
}

// 6. Short payments: invoice amount minus a deduction, narration cites the invoice.
for (let i = 0; i < 4; i += 1) {
  const sp = openSales[(i * 5 + 9) % openSales.length];
  if (!sp || paidSales.has(sp.invoice_no)) continue;
  paidSales.add(sp.invoice_no);
  const cut = Math.round(sp.amount * 0.02);
  txn({ day: Math.min(30, sp.day + 4), narration: narr({ dir: 'CR', party: sp.cust, ref: sp.invoice_no, channel: 'NEFT', messy: 0 }), ref: sp.invoice_no, credit: sp.amount - cut, expected: 'exception', docs: [sp.invoice_no], klass: 'short_payment', note: `deduction of ${cut}` });
}

// 7. Advances: customer pays before any invoice exists.
for (let i = 0; i < 3; i += 1) {
  const cust = CUSTOMERS[(i * 7 + 2) % CUSTOMERS.length];
  txn({ day: 6 + i * 7, narration: narr({ dir: 'CR', party: cust, ref: '', channel: 'UPI', messy: 1 }), credit: money(15000, 60000), expected: 'exception', docs: [], klass: 'customer_advance', note: 'no invoice on file yet' });
}

// 8. Bank charges and interest: no document exists, they still need a ledger line.
const chargeNarr = ['SB INT.PD:NOV2026', 'GST+CHARGES NOV26', 'ATM CASH WDL 512345 KORAMANGALA', 'SMS ALERT CHARGES NOV', 'NEFT CHARGES BATCH', 'MIN BAL CHARGES Q3'];
chargeNarr.forEach((n, i) => {
  txn({ day: 3 + i * 4, narration: n, debit: [1250, 236, 20000, 59, 118, 590][i], expected: 'classified', docs: [], klass: 'bank_charge' });
});

// 9. Unknown counterparty: a debit to a payee that is not in the vendor master.
txn({ day: 12, narration: 'UPI/DR/556677889900/RAJESH KUMAR SINGH/HDFC/rajesh@ybl', debit: 34500, expected: 'exception', docs: [], klass: 'unknown_payee', note: 'not in vendor master' });
txn({ day: 21, narration: 'IMPS/P2A/998877665544/OM PRAKASH ENTERPRISES/AXIS/om@axl', debit: 78900, expected: 'exception', docs: [], klass: 'unknown_payee', note: 'not in vendor master' });

// 10. Near miss: pays a vendor whose name looks like another vendor's alias.
txn({ day: 18, narration: 'NEFT DR-HDFC0001234-SUNRISE TRADING CO-INV-9999', debit: 56000, expected: 'exception', docs: [], klass: 'near_miss', note: 'similar name, different account' });

// 11. Reversal: a cheque credited and then returned for insufficient funds.
const bounce = openSales.find((p) => !paidSales.has(p.invoice_no) && p.day <= 6) || openSales[0];
if (bounce) {
  paidSales.add(bounce.invoice_no);
  txn({ day: Math.min(30, bounce.day + 3), narration: narr({ dir: 'CR', party: bounce.cust, ref: bounce.invoice_no, channel: 'CHQ', messy: 0 }), ref: bounce.invoice_no, credit: bounce.amount, expected: 'matched', docs: [bounce.invoice_no], klass: 'sale_settled' });
  txn({ day: Math.min(30, bounce.day + 8), narration: `CHQ RETURN - INSUFFICIENT FUNDS - ${bounce.cust[1]}`, ref: bounce.invoice_no, debit: bounce.amount, expected: 'exception', docs: [bounce.invoice_no], klass: 'reversal', note: 'cheque bounced' });
}

txns.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.txn_id < b.txn_id ? -1 : 1));

// Running balance
let bal = 1240500;
for (const t of txns) {
  bal += (Number(t.credit) || 0) - (Number(t.debit) || 0);
  t.balance = bal;
}

function csv(rows, cols) {
  const esc = (v) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v ?? '').replace(/"/g, '""')}"` : String(v ?? ''));
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n';
}

const dir = path.join(process.cwd(), 'data', 'ledgerworks-nov-2026');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'bank_statement.csv'), csv(txns, ['txn_id', 'date', 'value_date', 'narration', 'ref', 'debit', 'credit', 'balance']));
fs.writeFileSync(path.join(dir, 'sales_invoices.csv'), csv(invoices, ['invoice_no', 'date', 'customer', 'gstin', 'amount', 'due_date']));
fs.writeFileSync(path.join(dir, 'purchase_bills.csv'), csv(bills, ['bill_no', 'date', 'vendor', 'gstin', 'amount', 'due_date']));
fs.writeFileSync(path.join(dir, 'vendor_master.csv'), csv(VENDORS.map((v, i) => ({ vendor: v[0], gstin: gstin((i * 11) % 900 + 100), bank_last4: String(1000 + i * 37).slice(-4), upi: v[2], alias: v[1] })), ['vendor', 'gstin', 'bank_last4', 'upi', 'alias']));
fs.writeFileSync(path.join(dir, 'customer_master.csv'), csv(CUSTOMERS.map((c, i) => ({ customer: c[0], gstin: gstin((i * 13) % 900 + 100), upi: c[2], alias: c[1] })), ['customer', 'gstin', 'upi', 'alias']));

const counts = {};
for (const t of Object.values(truth)) counts[t.class] = (counts[t.class] || 0) + 1;
fs.writeFileSync(path.join(dir, 'ground_truth.json'), JSON.stringify({ dataset: 'ledgerworks-nov-2026', seed: SEED, generated_for: 'synthetic benchmark', counts, lines: truth }, null, 2));

console.log('transactions', txns.length, 'invoices', invoices.length, 'bills', bills.length);
console.log(counts);
