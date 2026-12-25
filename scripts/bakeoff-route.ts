/**
 * Bake-off routing for direct provider keys and OpenRouter.
 *
 * `--routing auto` prefers the direct key for the model's own provider, then
 * falls back to `OPENROUTER_API_KEY`. `--routing direct` never uses OpenRouter.
 * `--routing openrouter` always uses OpenRouter. A `--models` entry may also
 * force a route: `openrouter:openai/gpt-5`, `openai:gpt-5`, `xai:grok-4`.
 */

import type { LLMConfig, LLMProvider, MonkeyLLMConfig } from '../src/types.js';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const XAI_BASE_URL = 'https://api.x.ai/v1';

export type BakeoffRouting = 'auto' | 'direct' | 'openrouter';

export type DirectProvider = 'openai' | 'anthropic' | 'gemini' | 'mistral' | 'groq' | 'xai';

export interface ParsedBakeoffModel {
  raw: string;
  /** Explicit route from a `provider:model` prefix, if present. */
  force?: 'openrouter' | DirectProvider;
  /** Model id with the routing prefix removed. */
  model: string;
}

export interface ResolvedBakeoffRoute {
  routing: 'direct' | 'openrouter';
  provider: LLMProvider;
  plannerModel: string;
  llm: MonkeyLLMConfig;
}

const DIRECT_PREFIXES: Record<string, DirectProvider> = {
  openai: 'openai',
  anthropic: 'anthropic',
  gemini: 'gemini',
  google: 'gemini',
  mistral: 'mistral',
  groq: 'groq',
  xai: 'xai',
  'x-ai': 'xai',
};

export function parseRoutingFlag(raw: string | undefined): BakeoffRouting {
  if (raw === undefined || raw === '') return 'auto';
  const value = raw.trim().toLowerCase();
  if (value === 'auto' || value === 'direct' || value === 'openrouter') return value;
  throw new Error('--routing must be auto, direct, or openrouter.');
}

export function parseBakeoffModel(raw: string): ParsedBakeoffModel {
  const trimmed = raw.trim();
  const colon = trimmed.indexOf(':');
  if (colon > 0) {
    const prefix = trimmed.slice(0, colon).toLowerCase();
    const rest = trimmed.slice(colon + 1).trim();
    if (prefix === 'openrouter' && rest) {
      return { raw: trimmed, force: 'openrouter', model: rest };
    }
    const direct = DIRECT_PREFIXES[prefix];
    if (direct && rest) {
      return { raw: trimmed, force: direct, model: rest };
    }
  }
  return { raw: trimmed, model: trimmed };
}

export function modelLooksLikeOpenRouterSlug(model: string): boolean {
  return /^[a-z0-9._-]+\/.+/i.test(model.trim());
}

export function inferDirectProvider(model: string): DirectProvider | undefined {
  const parsed = parseBakeoffModel(model);
  if (parsed.force && parsed.force !== 'openrouter') return parsed.force;
  const id = parsed.model.toLowerCase();
  if (id.startsWith('openai/')) return 'openai';
  if (id.startsWith('anthropic/')) return 'anthropic';
  if (id.startsWith('google/') || id.startsWith('gemini/')) return 'gemini';
  if (id.startsWith('mistral/') || id.startsWith('mistralai/')) return 'mistral';
  if (id.startsWith('groq/')) return 'groq';
  if (id.startsWith('x-ai/') || id.startsWith('xai/')) return 'xai';
  if (id.startsWith('meta-llama/') || id.startsWith('llama-')) return 'groq';
  if (id.startsWith('gpt-') || id.startsWith('o1') || id.startsWith('o3') || id.startsWith('o4')) return 'openai';
  if (id.startsWith('claude-')) return 'anthropic';
  if (id.startsWith('gemini-')) return 'gemini';
  if (id.startsWith('grok-')) return 'xai';
  if (id.startsWith('mistral-')) return 'mistral';
  return undefined;
}

export function toBareModelId(model: string): string {
  const parsed = parseBakeoffModel(model);
  let id = parsed.model.trim();
  const slash = id.indexOf('/');
  if (slash > 0) id = id.slice(slash + 1);
  const provider = inferDirectProvider(parsed.model);
  if (provider === 'anthropic') {
    id = id.replace(/^(claude-[a-z0-9]+-\d+)\.(\d+)/i, '$1-$2');
  }
  if (provider === 'groq' && /llama-3\.3-70b-instruct/i.test(id)) {
    id = 'llama-3.3-70b-versatile';
  }
  return id;
}

export function toOpenRouterSlug(model: string): string {
  const parsed = parseBakeoffModel(model);
  const trimmed = parsed.model.trim();
  if (modelLooksLikeOpenRouterSlug(trimmed)) {
    return trimmed.replace(/^google\//i, 'google/').replace(/^xai\//i, 'x-ai/');
  }
  const id = trimmed.toLowerCase();
  if (id.startsWith('gpt-') || id.startsWith('o1') || id.startsWith('o3') || id.startsWith('o4')) {
    return `openai/${trimmed}`;
  }
  if (id.startsWith('claude-')) {
    return `anthropic/${trimmed.replace(/^(claude-[a-z0-9]+-\d+)-(\d+)/i, '$1.$2')}`;
  }
  if (id.startsWith('gemini-')) return `google/${trimmed}`;
  if (id.startsWith('grok-')) return `x-ai/${trimmed}`;
  if (id.startsWith('llama-')) return `meta-llama/${trimmed.replace(/-versatile$/i, '-instruct')}`;
  if (id.startsWith('deepseek-')) return `deepseek/${trimmed}`;
  if (id.startsWith('qwen/')) return trimmed;
  if (id.startsWith('qwen-')) return `qwen/${trimmed}`;
  if (id.startsWith('mistral-')) return `mistralai/${trimmed}`;
  return trimmed;
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name];
  return value && value.trim() ? value : undefined;
}

function geminiKey(env: NodeJS.ProcessEnv): string | undefined {
  return envValue(env, 'GEMINI_API_KEY') || envValue(env, 'GOOGLE_API_KEY');
}

export function directKeyFor(provider: DirectProvider, env: NodeJS.ProcessEnv): string | undefined {
  switch (provider) {
    case 'openai':
      return envValue(env, 'OPENAI_API_KEY');
    case 'anthropic':
      return envValue(env, 'ANTHROPIC_API_KEY');
    case 'gemini':
      return geminiKey(env);
    case 'mistral':
      return envValue(env, 'MISTRAL_API_KEY');
    case 'groq':
      return envValue(env, 'GROQ_API_KEY');
    case 'xai':
      return envValue(env, 'XAI_API_KEY');
  }
}

function openRouterKey(env: NodeJS.ProcessEnv): string | undefined {
  return envValue(env, 'OPENROUTER_API_KEY') || envValue(env, 'OPENAI_COMPATIBLE_API_KEY');
}

function openRouterBase(env: NodeJS.ProcessEnv): string {
  return envValue(env, 'OPENAI_COMPATIBLE_BASE_URL') || OPENROUTER_BASE_URL;
}

function directConfig(provider: DirectProvider, model: string, env: NodeJS.ProcessEnv): LLMConfig {
  const apiKey = directKeyFor(provider, env);
  if (!apiKey) {
    throw new Error(`No direct API key for ${provider}. Set the matching provider key, or use --routing openrouter.`);
  }
  if (provider === 'xai') {
    return {
      provider: 'openai_compatible',
      model,
      apiKey,
      baseURL: XAI_BASE_URL,
    };
  }
  return { provider, model, apiKey };
}

function openRouterConfig(model: string, env: NodeJS.ProcessEnv): LLMConfig {
  const apiKey = openRouterKey(env);
  if (!apiKey) {
    throw new Error('OpenRouter routing needs OPENROUTER_API_KEY.');
  }
  return {
    provider: 'openai_compatible',
    model,
    apiKey,
    baseURL: openRouterBase(env),
  };
}

function cheapDirectProvider(env: NodeJS.ProcessEnv): DirectProvider | undefined {
  const order: DirectProvider[] = ['gemini', 'openai', 'anthropic', 'mistral', 'groq', 'xai'];
  return order.find(provider => Boolean(directKeyFor(provider, env)));
}

function cheapDirectModel(provider: DirectProvider): string {
  switch (provider) {
    case 'openai':
      return 'gpt-4o-mini';
    case 'anthropic':
      return 'claude-haiku-4-5';
    case 'gemini':
      return 'gemini-flash-lite-latest';
    case 'mistral':
      return 'mistral-small-latest';
    case 'groq':
      return 'llama-3.3-70b-versatile';
    case 'xai':
      return 'grok-3-mini';
  }
}

function explorerConfig(routing: BakeoffRouting, env: NodeJS.ProcessEnv): LLMConfig {
  if (routing === 'openrouter') {
    return openRouterConfig('openai/gpt-4o-mini', env);
  }
  const cheap = cheapDirectProvider(env);
  if (cheap) return directConfig(cheap, cheapDirectModel(cheap), env);
  if (routing === 'direct') {
    throw new Error('Direct routing needs one of OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, GOOGLE_API_KEY, XAI_API_KEY, GROQ_API_KEY, or MISTRAL_API_KEY.');
  }
  return openRouterConfig('openai/gpt-4o-mini', env);
}

function explorerRouting(routing: BakeoffRouting, env: NodeJS.ProcessEnv): BakeoffRouting {
  if (routing !== 'auto') return routing;
  return cheapDirectProvider(env) ? 'direct' : 'openrouter';
}

function choosePlannerRoute(
  parsed: ParsedBakeoffModel,
  routing: BakeoffRouting,
  env: NodeJS.ProcessEnv,
): 'direct' | 'openrouter' {
  if (parsed.force === 'openrouter' || routing === 'openrouter') return 'openrouter';
  const provider = parsed.force && parsed.force !== 'openrouter'
    ? parsed.force
    : inferDirectProvider(parsed.model);
  if (parsed.force && parsed.force !== 'openrouter') return 'direct';
  if (routing === 'direct') return 'direct';

  // auto: prefer the direct key for this model's provider.
  if (provider && directKeyFor(provider, env)) return 'direct';
  if (openRouterKey(env)) return 'openrouter';
  if (provider) return 'direct';
  throw new Error(`Cannot route model "${parsed.raw}". Pass a known model id or an OpenRouter slug, and set a provider key or OPENROUTER_API_KEY.`);
}

/**
 * Resolve explorer/planner/runner config for one planner model.
 * Explorer and runner stay on the cheap model for the chosen routing mode.
 */
export function resolveBakeoffRoute(
  rawModel: string,
  routing: BakeoffRouting = 'auto',
  env: NodeJS.ProcessEnv = process.env,
): ResolvedBakeoffRoute {
  const parsed = parseBakeoffModel(rawModel);
  const plannerRoute = choosePlannerRoute(parsed, routing, env);
  const explorer = explorerConfig(explorerRouting(routing, env), env);

  if (plannerRoute === 'openrouter') {
    const plannerModel = toOpenRouterSlug(parsed.model);
    const planner = openRouterConfig(plannerModel, env);
    return {
      routing: 'openrouter',
      provider: 'openai_compatible',
      plannerModel,
      llm: { explorer, planner, runner: explorer },
    };
  }

  const provider = (parsed.force && parsed.force !== 'openrouter')
    ? parsed.force
    : inferDirectProvider(parsed.model);
  if (!provider) {
    throw new Error(`Direct routing cannot infer a provider for "${parsed.raw}". Use provider:model, for example openai:gpt-5.`);
  }
  const plannerModel = toBareModelId(parsed.model);
  const planner = directConfig(provider, plannerModel, env);
  return {
    routing: 'direct',
    provider: planner.provider,
    plannerModel,
    llm: { explorer, planner, runner: explorer },
  };
}

/** Back-compat helper used by earlier bake-off tests. */
export function resolveBakeoffLLMConfig(
  models: string[] = [],
  env: NodeJS.ProcessEnv = process.env,
  routing: BakeoffRouting = 'auto',
): MonkeyLLMConfig {
  const first = models[0] ?? 'gpt-4o';
  return resolveBakeoffRoute(first, routing, env).llm;
}
