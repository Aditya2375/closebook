// Thresholds and budgets live here so a reviewer can see exactly how much
// freedom the agents have.
export const config = {
  autoMatchThreshold: 0.90,   // matcher may propose on its own above this
  ambiguousGap: 0.08,         // top two candidates must be this far apart
  investigateFloor: 0.55,     // below this, the line goes straight to exceptions
  amountTolerancePct: 2,      // short payments and bank charges live here
  dateWindowDays: 45,         // a payment can trail its document by this much
  shortPaymentFloorPct: 0.5,  // beyond this gap the amount is not the same money
  investigatorMaxRounds: 3,
  investigatorToolsPerRound: 2,
  investigateQueueCap: 60,
  investigatorModelItems: 8,
  llmTimeoutMs: 22000,
  llmCallsPerRun: 12,
  maxNarrationBatch: 24
};

export const providerChain = () => {
  const chain = [];
  if (process.env.NVIDIA_API_KEY) {
    chain.push({
      name: 'nvidia',
      url: 'https://integrate.api.nvidia.com/v1/chat/completions',
      key: process.env.NVIDIA_API_KEY,
      model: process.env.NVIDIA_MODEL || 'nvidia/nemotron-3-ultra-550b-a55b'
    });
  }
  if (process.env.OPENROUTER_API_KEY) {
    chain.push({
      name: 'openrouter',
      url: 'https://openrouter.ai/api/v1/chat/completions',
      key: process.env.OPENROUTER_API_KEY,
      model: process.env.OPENROUTER_MODEL || 'google/gemma-4-31b-it:free'
    });
  }
  return chain;
};
