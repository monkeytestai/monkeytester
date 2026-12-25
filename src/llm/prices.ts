/**
 * USD prices per 1M tokens, used by the bake-off harness.
 *
 * Figures are public list prices. A model that is not in the table still
 * reports tokens; its cost is null rather than a guess. `estimateCostUsd`
 * prices each step at that step's model, so explorer tokens are not billed
 * at the planner rate.
 *
 * `priceForModel` accepts a bare id, a provider-prefixed id
 * (`openai/gpt-4o`, `anthropic:claude-sonnet-4-5`), and a dated snapshot
 * (`gpt-4o-2024-11-20`, `claude-haiku-4-5-20251001`). The longest matching
 * table key wins, so `gpt-5-mini` is not priced as `gpt-5`.
 */

export interface ModelPrice {
  /** USD per 1M uncached prompt tokens. */
  inputPerMillion: number;
  /** USD per 1M completion tokens. */
  outputPerMillion: number;
  /**
   * USD per 1M cached prompt tokens. When omitted, cached tokens use
   * `inputPerMillion`.
   */
  cachedInputPerMillion?: number;
  /**
   * The provider no longer serves this id. The row stays so older token
   * logs can still be priced. Do not select it for a new run.
   */
  deprecated?: boolean;
}

export const MODEL_PRICES: Record<string, ModelPrice> = {
  'gpt-4o-mini': { inputPerMillion: 0.15, cachedInputPerMillion: 0.075, outputPerMillion: 0.6 },
  'gpt-4o': { inputPerMillion: 2.5, cachedInputPerMillion: 1.25, outputPerMillion: 10 },
  'gpt-4.1': { inputPerMillion: 2, cachedInputPerMillion: 0.5, outputPerMillion: 8 },
  'gpt-4.1-mini': { inputPerMillion: 0.4, cachedInputPerMillion: 0.1, outputPerMillion: 1.6 },
  'gpt-4.1-nano': {
    inputPerMillion: 0.1,
    cachedInputPerMillion: 0.025,
    outputPerMillion: 0.4,
    deprecated: true,
  },
  'gpt-5': { inputPerMillion: 1.25, cachedInputPerMillion: 0.125, outputPerMillion: 10 },
  'gpt-5-mini': { inputPerMillion: 0.25, cachedInputPerMillion: 0.025, outputPerMillion: 2 },
  'gpt-5-nano': { inputPerMillion: 0.05, cachedInputPerMillion: 0.005, outputPerMillion: 0.4 },
  'o4-mini': { inputPerMillion: 1.1, outputPerMillion: 4.4 },
  'claude-haiku-4-5': { inputPerMillion: 1, cachedInputPerMillion: 0.1, outputPerMillion: 5 },
  'claude-sonnet-4-5': { inputPerMillion: 3, cachedInputPerMillion: 0.3, outputPerMillion: 15 },
  'claude-haiku-5.5': { inputPerMillion: 0.1, outputPerMillion: 0.5 },
  'claude-haiku-5-5': { inputPerMillion: 0.1, outputPerMillion: 0.5 },
  'claude-sonnet-5.6': { inputPerMillion: 2, outputPerMillion: 10 },
  'claude-sonnet-5-6': { inputPerMillion: 2, outputPerMillion: 10 },
  'claude-sonnet-4.6': { inputPerMillion: 3, outputPerMillion: 15 },
  'claude-sonnet-4-6': { inputPerMillion: 3, outputPerMillion: 15 },
  'claude-opus-4.6': { inputPerMillion: 5, outputPerMillion: 25 },
  'claude-opus-4-6': { inputPerMillion: 5, outputPerMillion: 25 },
  'anthropic/claude-haiku-5.5': { inputPerMillion: 0.1, outputPerMillion: 0.5 },
  'anthropic/claude-sonnet-5.6': { inputPerMillion: 2, outputPerMillion: 10 },
  'anthropic/claude-sonnet-4.6': { inputPerMillion: 3, outputPerMillion: 15 },
  'anthropic/claude-opus-4.6': { inputPerMillion: 5, outputPerMillion: 25 },
  'claude-3-5-haiku-latest': { inputPerMillion: 0.8, outputPerMillion: 4 },
  /**
   * Alias currently served as Gemini 3.5 Flash-Lite.
   * Previous 2.5 Flash-Lite list price was $0.10 / $0.40.
   */
  'gemini-flash-lite-latest': { inputPerMillion: 0.3, cachedInputPerMillion: 0.03, outputPerMillion: 2.5 },
  /**
   * Alias currently served as Gemini 3.8 Flash. Google bills the
   * introductory rate through 31 Dec 2026 ($0.75 / $3.75); the standard
   * list price from 1 Jan 2027 is $1.50 / $7.50.
   */
  'gemini-flash-latest': { inputPerMillion: 0.75, cachedInputPerMillion: 0.075, outputPerMillion: 3.75 },
  'gemini-2.0-flash': { inputPerMillion: 0.1, outputPerMillion: 0.4 },
  'gemini-2.5-pro': {
    inputPerMillion: 1.25,
    cachedInputPerMillion: 0.125,
    outputPerMillion: 10,
    deprecated: true,
  },
  'gemini-2.5-flash': {
    inputPerMillion: 0.3,
    cachedInputPerMillion: 0.03,
    outputPerMillion: 2.5,
    deprecated: true,
  },
  'gemini-2.5-flash-lite': { inputPerMillion: 0.1, cachedInputPerMillion: 0.01, outputPerMillion: 0.4 },
  'gemini-3.5-flash-lite': { inputPerMillion: 0.3, cachedInputPerMillion: 0.03, outputPerMillion: 2.5 },
  'gemini-3.1-pro-preview': { inputPerMillion: 2, outputPerMillion: 12 },
  'google/gemini-3.5-flash-lite': { inputPerMillion: 0.3, cachedInputPerMillion: 0.03, outputPerMillion: 2.5 },
  'google/gemini-3.1-pro-preview': { inputPerMillion: 2, outputPerMillion: 12 },
  'google/gemini-2.5-flash-lite': { inputPerMillion: 0.1, cachedInputPerMillion: 0.01, outputPerMillion: 0.4 },
  'mistral-small-latest': { inputPerMillion: 0.1, outputPerMillion: 0.3 },
  'mistral-large-latest': { inputPerMillion: 2, outputPerMillion: 6 },
  'llama-3.3-70b-versatile': { inputPerMillion: 0.59, outputPerMillion: 0.79 },
  /** OpenRouter / Together slug for the same Llama 3.3 70B instruct weights. */
  'llama-3.3-70b-instruct': { inputPerMillion: 0.59, outputPerMillion: 0.79 },
  'grok-4.20': { inputPerMillion: 1.25, outputPerMillion: 2.5 },
  'grok-4.7': { inputPerMillion: 2, outputPerMillion: 6 },
  'x-ai/grok-4.20': { inputPerMillion: 1.25, outputPerMillion: 2.5 },
  'x-ai/grok-4.7': { inputPerMillion: 2, outputPerMillion: 6 },
  'openai/gpt-5': { inputPerMillion: 1.25, cachedInputPerMillion: 0.125, outputPerMillion: 10 },
  'openai/gpt-5-mini': { inputPerMillion: 0.25, cachedInputPerMillion: 0.025, outputPerMillion: 2 },
  'openai/gpt-4.1': { inputPerMillion: 2, cachedInputPerMillion: 0.5, outputPerMillion: 8 },
  'openai/gpt-4.1-mini': { inputPerMillion: 0.4, cachedInputPerMillion: 0.1, outputPerMillion: 1.6 },
  'openai/gpt-4o-mini': { inputPerMillion: 0.15, cachedInputPerMillion: 0.075, outputPerMillion: 0.6 },
  'grok-4': { inputPerMillion: 3, outputPerMillion: 15, deprecated: true },
  'grok-3': { inputPerMillion: 3, outputPerMillion: 15, deprecated: true },
  'grok-3-mini': { inputPerMillion: 0.3, outputPerMillion: 0.5, deprecated: true },
  'deepseek-chat': {
    inputPerMillion: 0.28,
    cachedInputPerMillion: 0.028,
    outputPerMillion: 0.42,
    deprecated: true,
  },
  'deepseek-reasoner': {
    inputPerMillion: 0.28,
    cachedInputPerMillion: 0.028,
    outputPerMillion: 0.42,
    deprecated: true,
  },
  'qwen-2.5-72b-instruct': { inputPerMillion: 0.36, outputPerMillion: 0.4 },
};

/** One completed call, priced at its own model. */
export interface TokenCostStep {
  model?: string;
  promptTokens: number;
  completionTokens: number;
  /** Of `promptTokens`, how many were served from the prompt cache. */
  cachedTokens?: number;
}

const PROVIDER_PREFIX = /^(?:openai|anthropic|google|gemini|x-ai|xai|groq|deepseek|qwen|openrouter|mistral|meta-llama|meta)[/:]/i;

function normalizeModelId(model: string): string {
  let key = model.trim().toLowerCase();
  while (PROVIDER_PREFIX.test(key)) {
    key = key.replace(PROVIDER_PREFIX, '');
  }
  // OpenRouter writes Claude 4.5 ids with a dot: claude-sonnet-4.5.
  key = key.replace(/^(claude-[a-z0-9]+-\d+)\.(\d+)/, '$1-$2');
  return key;
}

function snapshotOf(model: string, key: string): boolean {
  if (model === key) return true;
  if (!model.startsWith(key)) return false;
  const next = model.charAt(key.length);
  return next === '-' || next === '@' || next === ':';
}

export function priceForModel(model: string | undefined): ModelPrice | undefined {
  if (!model) return undefined;
  if (MODEL_PRICES[model]) return MODEL_PRICES[model];
  const raw = model.toLowerCase();
  const exact = Object.keys(MODEL_PRICES).find(name => name.toLowerCase() === raw);
  if (exact) return MODEL_PRICES[exact];

  const normalized = normalizeModelId(model);
  if (MODEL_PRICES[normalized]) return MODEL_PRICES[normalized];
  const normalizedExact = Object.keys(MODEL_PRICES).find(name => name.toLowerCase() === normalized);
  if (normalizedExact) return MODEL_PRICES[normalizedExact];
  const dotted = normalized.replace(/^(claude-[a-z0-9]+-\d+)-(\d+)$/, '$1.$2');
  if (dotted !== normalized && MODEL_PRICES[dotted]) return MODEL_PRICES[dotted];

  const keys = Object.keys(MODEL_PRICES).sort((a, b) => b.length - a.length);
  const prefix = keys.find(name => snapshotOf(normalized, name.toLowerCase()));
  return prefix ? MODEL_PRICES[prefix] : undefined;
}

function roundUsd(usd: number): number {
  return Math.round(usd * 1_000_000) / 1_000_000;
}

function costOf(price: ModelPrice, promptTokens: number, completionTokens: number, cachedTokens = 0): number {
  const cached = Math.min(Math.max(0, cachedTokens), Math.max(0, promptTokens));
  const fresh = Math.max(0, promptTokens) - cached;
  const cachedRate = price.cachedInputPerMillion ?? price.inputPerMillion;
  return (fresh * price.inputPerMillion + cached * cachedRate + Math.max(0, completionTokens) * price.outputPerMillion) / 1_000_000;
}

/**
 * USD for one model, or for a list of steps each priced at its own model.
 * Null when any step with tokens has no row in `MODEL_PRICES`.
 */
export function estimateCostUsd(
  model: string | undefined,
  promptTokens: number,
  completionTokens: number,
): number | null;
export function estimateCostUsd(steps: TokenCostStep[]): number | null;
export function estimateCostUsd(
  modelOrSteps: string | undefined | TokenCostStep[],
  promptTokens?: number,
  completionTokens?: number,
): number | null {
  if (Array.isArray(modelOrSteps)) {
    if (modelOrSteps.length === 0) return 0;
    let total = 0;
    for (const step of modelOrSteps) {
      const price = priceForModel(step.model);
      if (!price) return null;
      total += costOf(price, step.promptTokens, step.completionTokens, step.cachedTokens);
    }
    return roundUsd(total);
  }
  const price = priceForModel(modelOrSteps);
  if (!price) return null;
  return roundUsd(costOf(price, promptTokens ?? 0, completionTokens ?? 0));
}
