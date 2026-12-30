// One small client for every model call in the pipeline.
//
// The rules the rest of the system relies on:
//  - every call asks for JSON and is validated against a schema
//  - one repair attempt, then the caller gets a typed failure and falls back
//  - providers fail over in order, with a breaker so a dead provider is skipped
//  - a run has a hard call budget, so a runaway loop cannot burn the day's quota
import { config, providerChain } from './config.js';

const breaker = new Map(); // provider -> { failures, openedAt }

function breakerOpen(name) {
  const b = breaker.get(name);
  if (!b) return false;
  if (b.failures < 3) return false;
  if (Date.now() - b.openedAt > 300000) { breaker.delete(name); return false; }
  return true;
}

function noteFailure(name) {
  const b = breaker.get(name) || { failures: 0, openedAt: 0 };
  b.failures += 1;
  if (b.failures >= 3) b.openedAt = Date.now();
  breaker.set(name, b);
}

export class LlmUnavailable extends Error {}

export function makeLlm({ trace = () => {}, budget = config.llmCallsPerRun } = {}) {
  const state = { calls: 0, promptTokens: 0, completionTokens: 0, provider: null };

  async function once(provider, { system, user, maxTokens, temperature }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.llmTimeoutMs);
    const started = Date.now();
    try {
      const res = await fetch(provider.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.key}` },
        body: JSON.stringify({
          model: provider.model,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          temperature: temperature ?? 0,
          max_tokens: maxTokens ?? 900,
          response_format: { type: 'json_object' }
        }),
        signal: controller.signal
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`${provider.name} ${res.status}: ${(body.error && (body.error.message || body.error)) || 'request failed'}`);
      const choice = (body.choices || [])[0] || {};
      let content = (choice.message && choice.message.content) || '';
      if (!content && choice.message && choice.message.reasoning_content) {
        // Some reasoning models put the answer in the reasoning field when they
        // run out of completion budget. Take the JSON if it is there.
        const reasoning = String(choice.message.reasoning_content);
        const brace = reasoning.lastIndexOf('{"actions"');
        if (brace >= 0) content = reasoning.slice(brace);
      }
      if (!content) throw new Error(`${provider.name}: empty completion`);
      state.promptTokens += (body.usage && body.usage.prompt_tokens) || 0;
      state.completionTokens += (body.usage && body.usage.completion_tokens) || 0;
      return { content, ms: Date.now() - started };
    } finally {
      clearTimeout(timer);
    }
  }

  function parseJson(text) {
    const cleaned = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    const start = cleaned.search(/[[{]/);
    if (start < 0) throw new Error('no JSON in completion');
    return JSON.parse(cleaned.slice(start));
  }

  async function call({ system, user, validate, label, maxTokens, temperature }) {
    if (state.calls >= budget) throw new LlmUnavailable(`call budget of ${budget} used`);
    const chain = providerChain();
    if (!chain.length) throw new LlmUnavailable('no model provider configured');
    let lastError = null;
    for (const provider of chain) {
      if (breakerOpen(provider.name)) continue;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        state.calls += 1;
        try {
          const ask = attempt === 0 ? user : `${user}\n\nYour previous reply was rejected: ${lastError && lastError.message}. Reply with valid JSON only, matching the schema exactly.`;
          const out = await once(provider, { system, user: ask, maxTokens, temperature });
          const json = parseJson(out.content);
          if (validate) validate(json);
          state.provider = provider.name;
          trace({ type: 'llm', label, provider: provider.name, model: provider.model, ms: out.ms, attempt });
          return json;
        } catch (err) {
          lastError = err;
          if (/4\d\d/.test(String(err.message)) && !/429/.test(String(err.message))) noteFailure(provider.name);
        }
      }
      noteFailure(provider.name);
      trace({ type: 'llm_failover', label, provider: provider.name, error: String(lastError && lastError.message).slice(0, 200) });
    }
    throw new LlmUnavailable(`all providers failed: ${lastError && lastError.message}`);
  }

  return { call, stats: state };
}
