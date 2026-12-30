# Closebook

An agent that closes a month of books and can prove every line it closes.

**Live:** https://closebook-3y3e.onrender.com (free instance, first load takes a few seconds)

Closebook reconciles a bank statement against the sales invoices and purchase bills of a small business. It matches what it can prove, classifies what needs no document, and stops on everything else with the evidence it collected and a recommendation. The output is a close pack an accountant can sign, a journal export, and an append-only decisions ledger.

The point is not that it matches transactions. The point is that a match is only recorded when a second, blind pass can re-derive it from the source rows. Everything else is escalated. On the shipped ledger it closes 94.1% of lines with 100% precision on what it confirms, and escalates 100% of the twelve problems planted in the data.

## Why this shape

A reconciliation agent that is 95% right is worse than no agent, because someone still has to check all of it. So the design optimises for a different number: how much of the work can be removed from the reviewer's desk without moving any risk onto it.

That leads to three rules the code enforces:

1. **The matcher proposes, the verifier disposes.** The verifier never sees the matcher's score or the investigator's reasoning. It receives the claim and the primary records and recomputes amount, party, date order, prior settlement and reference consistency itself. Any failed check vetoes the claim, and a vetoed claim becomes an exception, not a match.
2. **Abstaining is a normal outcome.** There are thresholds in `src/config.js`, and every line that falls between them is investigated with tools, then either proved or escalated. Nothing is guessed into the ledger.
3. **The model is bounded.** It reads messy narrations, chooses which tool to run next, and writes explanations. It cannot invent a tool, exceed a step budget, or record a decision on its own authority. If it fails or times out, deterministic fallbacks finish the run and the trace says so.

## What a run does

| Stage | Agent | What happens |
| --- | --- | --- |
| 1 | Normaliser | Parses UPI, NEFT, IMPS, RTGS and cheque narrations into party, channel and document reference. A rule parser handles the well-formed lines; the model is only asked about the ones the rules cannot settle. |
| 2 | Matcher | Scores candidates on amount, party, date and reference, and matches outright only above a high score with a clear gap to the runner-up. |
| 3 | Investigator | A bounded tool loop for everything else: batch settlements, part payments, duplicate payments, unknown payees, bank charges. |
| 4 | Verifier | Recomputes every claim from the source rows. Passes become matches, failures become exceptions with the failed check named. |
| 5 | Registrar | Journal entries, exceptions with recommendations, the close pack, and the decisions ledger. |

## Results on the shipped ledger

`npm run bench` runs the whole pipeline headless against `data/ledgerworks-nov-2026` and scores it against the labels that ship with the data.

```
236 bank lines · 142 sales invoices · 118 purchase bills
216 matched · 6 classified · 14 exceptions
coverage 94.1%   verified precision 100.0%   exception recall 100.0%
2 proposals vetoed by the verifier
```

The twelve planted problems, all escalated rather than matched: a duplicate vendor payment, three short payments with deductions, three customer advances with no invoice, two payments to payees outside the vendor master, one near-miss payee with a similar name and a different account, one bounced cheque, and one transfer covering three bills (that one is resolved correctly as a batch).

Precision is measured on the 216 lines the agent confirmed on its own: every one of them settles exactly the documents the labels expect.

## Run it

```bash
npm install          # nothing to install, there are no dependencies
npm run generate     # rebuild the synthetic ledger (deterministic, seeded)
npm run bench        # headless run with metrics
npm test             # unit and pipeline tests
npm run dev          # web UI on http://localhost:3000
```

The model is optional. Set `NVIDIA_API_KEY` to let the normaliser and the investigator use a model; without it the deterministic paths run and the trace shows which stage fell back. `NVIDIA_MODEL` and an OpenRouter fallback (`OPENROUTER_API_KEY`) are also read.

## Layout

```
src/
  agents/normalizer.js   rule parser plus the one batched model call
  agents/matcher.js      candidate generation, scoring, routing
  agents/investigator.js bounded tool loop and evidence-based verdicts
  agents/verifier.js     the blind second pass
  tools.js               the allowlisted read-only tool surface
  llm.js                 JSON-only model client: schema check, repair, failover, budget
  pipeline.js            stage machine, journal, close pack, scoring
  http.js                one router for local dev and the deployment
public/                  the web UI, driven stage by stage from the browser
scripts/                 dataset generator, benchmark
data/ledgerworks-nov-2026/  synthetic November ledger and its labels
```

## Guardrails

- Tools are read-only and allowlisted in `src/tools.js`. There is no shell, no network and no write path inside a run.
- The verifier is blind by construction: `verifyStage` receives proposals and records, nothing else.
- Every model call is JSON-only, schema-checked, repaired once, then abandoned for a deterministic path.
- Provider failover with a breaker, a per-call timeout and a per-run call budget (`src/config.js`).
- The browser drives the run one stage at a time, so a serverless instance never holds a long request and a cold start cannot corrupt a run.
- Labels stay on the server. The page never receives the answer key.
- Human resolutions are recorded in the decisions ledger; a payee name confirmed once is applied on the next run before the model sees the line.

## What it does not do

- It does not post to an accounting system. The journal export is a CSV for a human to import.
- It does not read PDFs or scanned bills. The ledger arrives as CSV, which is what a small business exports from its bank and its billing tool.
- It does not claim to generalise beyond the patterns in the shipped data. The thresholds are explicit so they can be argued with.

## Credits

Node.js standard library only, no runtime dependencies. Model calls go to NVIDIA NIM's free tier, with OpenRouter as an optional fallback. The ledger is synthetic and generated by `scripts/generate_dataset.js` from a fixed seed; no real business data is in this repository.

MIT licensed.
