// Small helpers shared by the agents. No dependencies on purpose: the whole
// pipeline runs on Node's standard library.

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  const header = rows.shift();
  return rows.filter((r) => r.length === header.length && r.some((v) => v !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

export const rupees = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
export const money = (n) => Math.round(Number(n || 0) * 100) / 100;

export function daysBetween(a, b) {
  const d1 = Date.parse(`${a}T00:00:00Z`);
  const d2 = Date.parse(`${b}T00:00:00Z`);
  return Math.round((d2 - d1) / 86400000);
}

export function tokens(text) {
  return String(text || '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 2 && !STOP.has(t));
}

const STOP = new Set(['PVT', 'LTD', 'LIMITED', 'PRIVATE', 'AND', 'THE', 'CO', 'COMPANY', 'ENTERPRISES', 'STORE', 'STORES', 'TRADERS', 'INDIA', 'INV', 'BILL', 'CLEARING', 'PAYMENT', 'NEFT', 'IMPS', 'RTGS', 'UPI', 'CHQ', 'CASH', 'HDFC', 'ICIC', 'SBIN', 'YESB', 'AXIS', 'PAYTM', 'CLEAR', 'TRANSFER', 'REF', 'DEP']);

// Token overlap with a light fuzzy allowance for bank-truncated names.
export function similarity(a, b) {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  let hit = 0;
  for (const t of ta) {
    if (tb.some((u) => u === t || (t.length > 4 && (u.startsWith(t) || t.startsWith(u))))) hit += 1;
  }
  // The bank side usually carries extra words (channel, branch, city). Score the
  // overlap against the shorter side so noise does not punish a real match.
  return Math.min(1, hit / Math.min(ta.length, tb.length));
}

export function bestPartyMatch(text, master, nameKey) {
  let best = { score: 0, record: null };
  for (const rec of master) {
    const candidates = [rec[nameKey], rec.alias, rec.upi].filter(Boolean);
    const score = Math.max(...candidates.map((c) => similarity(text, c)));
    if (score > best.score) best = { score, record: rec };
  }
  return best;
}

export function extractRefs(narration) {
  const found = new Set();
  const text = String(narration || '').toUpperCase();
  for (const m of text.matchAll(/\b(INV|BILL)[-\s/]?(\d{3,6})\b/g)) found.add(`${m[1]}-${m[2]}`);
  return [...found];
}

export function subsetsSum(items, target, maxLen = 4, tolerance = 0) {
  const results = [];
  const walk = (start, chosen, sum) => {
    if (chosen.length && Math.abs(sum - target) <= tolerance) results.push([...chosen]);
    if (chosen.length >= maxLen) return;
    for (let i = start; i < items.length; i += 1) {
      const next = sum + Number(items[i].amount);
      if (next > target + tolerance) continue;
      chosen.push(items[i]);
      walk(i + 1, chosen, next);
      chosen.pop();
    }
  };
  walk(0, [], 0);
  return results.sort((a, b) => a.length - b.length);
}

export function nowIso() { return new Date().toISOString(); }
export function uid(prefix = 'run') { return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`; }

export function maskAccount(text) {
  return String(text || '').replace(/\b\d{9,18}\b/g, (m) => `${m.slice(0, 2)}****${m.slice(-2)}`);
}
