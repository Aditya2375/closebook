// The browser owns the run: it starts it, drives the five stages, keeps the
// state and renders the trace as it comes back. Nothing here decides anything
// about the books; it only displays what the agents did.
const STAGES = [
  ['normalise', 'Read the narrations'],
  ['match', 'Match against the books'],
  ['investigate', 'Investigate the rest'],
  ['verify', 'Verify every claim'],
  ['report', 'Write the close']
];

let state = null;
let dataset = null;
let busy = false;

const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function post(path, body) {
  const target = path.startsWith('/api/run/') ? '/api/run' : path === '/api/export' ? '/api/run' : path;
  const cmd = path === '/api/run/start' ? 'start' : path === '/api/run/stage' ? 'stage' : path === '/api/run/resolve' ? 'resolve' : path === '/api/export' ? 'export' : undefined;
  const payload = cmd ? { ...body, cmd } : body;
  const res = await fetch(target, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json;
}

function renderStages() {
  $('stages').innerHTML = STAGES.map(([id, label]) => `<li data-stage="${id}"><span class="dot"></span><span>${label}</span><span class="meta"></span></li>`).join('');
}
function setStage(id, cls, meta) {
  const li = document.querySelector(`li[data-stage="${id}"]`);
  if (!li) return;
  li.className = cls;
  if (meta !== undefined) li.querySelector('.meta').textContent = meta;
}

function addEvent(ev) {
  const el = document.createElement('div');
  if (ev.type === 'tool_call' || ev.kind === 'tool_call') {
    el.className = 'ev tool';
    el.innerHTML = `<div class="who"><b>tool</b> ${esc(ev.tool)}</div><p><code>${esc(JSON.stringify(ev.args || {}))}</code></p>${ev.result_count !== undefined ? `<div class="detail">${ev.result_count} row(s) back</div>` : ''}`;
  } else if (ev.type === 'llm') {
    el.className = 'ev';
    el.innerHTML = `<div class="who"><b>model</b> ${esc(ev.label || '')}</div><p>${esc(ev.provider)} · ${esc(ev.model || '')} · ${ev.ms}ms</p>`;
  } else if (ev.type === 'llm_failover' || ev.kind === 'warning') {
    el.className = 'ev warning';
    el.innerHTML = `<div class="who"><b>fallback</b> ${esc(ev.agent || '')}</div><p>${esc(ev.text || ev.error || '')}</p>`;
  } else {
    el.className = `ev${ev.kind === 'note' ? '' : ''}`;
    el.innerHTML = `<div class="who"><b>${esc(ev.agent || 'agent')}</b></div><p>${esc(ev.text || '')}</p>`;
  }
  $('trace').appendChild(el);
  $('trace').scrollTop = $('trace').scrollHeight;
}

function addDecisionEvents(events) {
  for (const ev of events) addEvent(ev);
}

function renderMetrics(m, llmCalls, toolCalls) {
  if (!m) return;
  $('mCoverage').textContent = m.coverage === undefined || m.coverage === null ? '—' : `${m.coverage}%`;
  $('mPrecision').textContent = m.precision === null || m.precision === undefined ? '—' : `${m.precision}%`;
  $('mRecall').textContent = m.exception_recall === undefined ? (m.exceptions === undefined ? '—' : `${m.exceptions}`) : `${m.exception_recall}%`;
  $('mLlm').textContent = llmCalls;
  $('mTools').textContent = toolCalls;
  $('excCount').textContent = m.exceptions;
}

function renderMatched() {
  const rows = state.decisions.filter((d) => d.status === 'matched').map((d) => {
    const t = state.txns.find((x) => x.txn_id === d.txn_id);
    return `<tr><td>${d.txn_id}</td><td>${t.date}</td><td>${d.doc_ids.join(' + ')}</td><td class="num">${fmt(t.debit || t.credit)}</td><td class="src ${d.source}">${d.source}</td><td>${(d.checks || []).filter((c) => c.pass).length}/${(d.checks || []).length}</td></tr>`;
  }).join('');
  document.querySelector('#matchedTable tbody').innerHTML = rows || '<tr><td colspan="6">Nothing matched yet.</td></tr>';
}

function checkList(checks) {
  if (!checks || !checks.length) return '';
  return `<div class="checks">${checks.map((c) => `<div class="check ${c.pass ? 'pass' : 'fail'}"><span class="mark2">${c.pass ? '✓' : '✕'}</span><span><span class="k">${esc(c.name)}</span> — expected ${esc(c.expected)}, saw ${esc(c.observed)}</span></div>`).join('')}</div>`;
}

function renderExceptions() {
  const list = state.decisions.filter((d) => d.status === 'exception');
  $('excCount').textContent = list.length;
  $('exceptionList').innerHTML = list.map((d) => {
    const t = state.txns.find((x) => x.txn_id === d.txn_id);
    const tag = d.vetoed ? 'vetoed' : d.klass;
    return `<details class="exc"><summary><span>${d.txn_id}</span><span class="amt">${fmt(t.debit || t.credit)}</span><span class="tag">${esc(tag)}</span></summary>
      <div class="body">
        <div class="narration">${esc(t.narration)}</div>
        <p>${esc(d.note || 'No document fits this line.')}</p>
        ${checkList(d.checks)}
        ${d.human ? `<p class="src">Handled: ${esc(d.human.action)}${d.human.note ? ' — ' + esc(d.human.note) : ''}</p>` : ''}
        <div class="actions">
          <button class="ok" data-act="accepted" data-txn="${d.txn_id}">Accept as matched</button>
          <button class="no" data-act="rejected" data-txn="${d.txn_id}">Reject</button>
          <button data-act="deferred" data-txn="${d.txn_id}">Leave for the accountant</button>
          <input placeholder="Remember this payee as…" data-alias="${d.txn_id}" value="${esc(t.counterparty)}" />
        </div>
      </div></details>`;
  }).join('') || '<p class="hint">No exceptions. Every line was proved.</p>';
}

function renderVerify() {
  const vetoed = state.decisions.filter((d) => d.vetoed);
  const verified = state.decisions.filter((d) => d.status === 'matched');
  $('verifyList').innerHTML = `<p class="hint">${verified.length} claims proved against the source rows, ${vetoed.length} vetoed.</p>` +
    vetoed.map((d) => {
      const t = state.txns.find((x) => x.txn_id === d.txn_id);
      return `<details class="exc"><summary><span>${d.txn_id}</span><span class="amt">${fmt(t.debit || t.credit)}</span><span class="tag">vetoed</span></summary><div class="body"><div class="narration">${esc(t.narration)}</div>${checkList(d.checks)}</div></details>`;
    }).join('');
}

function renderSummary() {
  const m = state.metrics || {};
  const lines = [
    `Run ${state.run_id} · ${state.dataset}`,
    `${m.lines} bank lines · ${m.matched} matched · ${m.classified} classified · ${m.exceptions} exceptions`,
    `Coverage ${m.coverage}% · precision ${m.precision === null || m.precision === undefined ? 'n/a' : m.precision + '%'} · exception recall ${m.exception_recall === undefined ? 'n/a' : m.exception_recall + '%'}`,
    m.vetoes ? `${m.vetoes} proposals vetoed by the verifier` : 'No proposals were vetoed',
    state.learned_aliases && Object.keys(state.learned_aliases).length ? `Ledger aliases learned: ${Object.entries(state.learned_aliases).map(([a, b]) => `${a} → ${b}`).join(', ')}` : 'No aliases learned yet'
  ];
  $('summary').textContent = lines.join('\n');
}

async function run() {
  if (busy) return;
  busy = true;
  $('runBtn').disabled = true;
  $('trace').innerHTML = '';
  $('status').textContent = 'running';
  $('status').className = 'status live';
  renderStages();
  let llmCalls = 0;
  let toolCalls = 0;
  try {
    const started = await post('/api/run/start', { learned_aliases: (state && state.learned_aliases) || {} });
    state = started.state;
    for (const [id, label] of STAGES) {
      setStage(id, 'live', 'running');
      const out = await post('/api/run/stage', { state, stage: id });
      state = out.state;
      llmCalls += out.llm ? out.llm.calls : 0;
      toolCalls = state.counters.tool_calls;
      addDecisionEvents(out.events || []);
      setStage(id, 'done', `${out.ms}ms`);
      if (out.summary && Object.keys(out.summary).length) {
        addEvent({ agent: id, kind: 'note', text: Object.entries(out.summary).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(' · ') });
      }
      renderMetrics(state.metrics || out.summary, llmCalls, toolCalls);
    }
    renderMatched();
    renderExceptions();
    renderVerify();
    renderSummary();
    $('status').textContent = 'closed with ' + (state.metrics.exceptions || 0) + ' to review';
    $('status').className = 'status done';
  } catch (err) {
    $('status').textContent = 'stopped: ' + err.message;
    $('status').className = 'status';
    addEvent({ type: 'llm_failover', text: err.message });
  } finally {
    busy = false;
    $('runBtn').disabled = false;
  }
}

async function resolve(txnId, action, aliasInput) {
  const alias = aliasInput && aliasInput.value && aliasInput.value.trim();
  const txn = state.txns.find((t) => t.txn_id === txnId);
  const out = await post('/api/run/resolve', {
    state, txn_id: txnId, action,
    alias_from: action === 'accepted' && alias ? txn.counterparty : undefined,
    alias_to: action === 'accepted' && alias ? alias : undefined
  });
  state = out.state;
  renderExceptions();
  renderMetrics(state.metrics);
  renderSummary();
  $('ledgerNote').textContent = state.learned_aliases && Object.keys(state.learned_aliases).length
    ? `Remembered: ${Object.entries(state.learned_aliases).map(([a, b]) => `${a} → ${b}`).join(', ')}. The next run applies it before the model sees the line.`
    : 'Aliases you confirm here are reused on the next run.';
}

async function exportFile(kind) {
  const out = await post('/api/export', { state, kind });
  const blob = new Blob([out.content], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = out.filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

document.addEventListener('click', (e) => {
  const tab = e.target.closest('#tabs button');
  if (tab) {
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b === tab));
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('on'));
    $(`view-${tab.dataset.view}`).classList.add('on');
  }
  const act = e.target.closest('button[data-act]');
  if (act) {
    const input = document.querySelector(`input[data-alias="${act.dataset.txn}"]`);
    resolve(act.dataset.txn, act.dataset.act, input);
  }
  const exp = e.target.closest('button[data-export]');
  if (exp) exportFile(exp.dataset.export);
});

$('runBtn').addEventListener('click', run);

(async () => {
  renderStages();
  try {
    const health = await fetch('/api/health').then((r) => r.json());
    const start = await post('/api/run/start', {});
    dataset = start.dataset;
    state = start.state;
    $('datasetChip').textContent = `${dataset.name} · ${dataset.transactions} lines · ${dataset.window}`;
    addEvent({ agent: 'closebook', kind: 'note', text: `Ledger loaded: ${dataset.transactions} bank lines, ${dataset.invoices} sales invoices, ${dataset.bills} purchase bills, ${dataset.vendors} vendors. ${health.model_configured ? 'Model connected.' : 'No model configured, the deterministic readers will run.'}` });
  } catch (err) {
    $('datasetChip').textContent = 'ledger failed to load';
  }
})();
