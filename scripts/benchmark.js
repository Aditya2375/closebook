// Headless run of the whole pipeline against the labelled dataset.
//   node scripts/benchmark.js            (uses the model when a key is present)
//   node scripts/benchmark.js --no-llm   (deterministic fallbacks only)
import path from 'node:path';
import { createRun, runStage, STAGES } from '../src/pipeline.js';
import { makeLlm } from '../src/llm.js';

const noLlm = process.argv.includes('--no-llm');
const llm = noLlm ? null : makeLlm({});
const datasetDir = path.join(process.cwd(), 'data', 'ledgerworks-nov-2026');
let state = createRun({ datasetDir });
const t0 = Date.now();
for (const stage of STAGES) {
  const out = await runStage({ state, stage, llm });
  state = out.state;
  console.log(`[${stage}] ${out.ms}ms`, JSON.stringify(out.summary));
  for (const e of out.events.filter((x) => x.kind === 'warning' || x.kind === 'llm_failover')) console.log('  !', e.text || e.error);
}
const m = state.metrics;
console.log('\n--- metrics ---');
console.log(JSON.stringify(m, null, 2));
console.log('runtime ms', Date.now() - t0, 'llm calls', llm ? llm.stats.calls : 0, 'tool calls', state.counters.tool_calls);
const misses = state.decisions.filter((d) => d.status === 'exception');
const byKlass = {};
for (const d of misses) byKlass[d.klass] = (byKlass[d.klass] || 0) + 1;
console.log('exceptions by type', byKlass);
