/**
 * Startup LLM resolution for `monkeytest mcp`.
 *
 * Zero-flag startup keeps `autoLLMConfig({ quality: 'balanced' })`.
 * Explicit `--provider` / `--base-url` / `--model` follow the CLI `run`
 * routing model: `--model` sets planner and runner, explorer stays on the
 * provider's cheap model unless `--explorer-model` is set.
 *
 * API keys are never accepted here. Callers read them from the environment.
 */

import { autoLLMConfig, CHEAP_FAST_MODEL, SMART_MODEL } from '../llm/presets.js';
import type { LLMConfig, LLMProvider, MonkeyLLMConfig } from '../types.js';

export const MCP_LLM_PROVIDERS: readonly LLMProvider[] = [
  'openai',
  'gemini',
  'anthropic',
  'mistral',
  'groq',
  'openai_compatible',
];

export interface McpStartupLlmOptions {
  /** Explicit provider. Same ids as `monkeytest run --provider`. */
  provider?: string;
  /** OpenAI-compatible endpoint, for example OpenRouter. */
  baseURL?: string;
  /**
   * Sets planner and runner models, matching `monkeytest run --model`.
   * Explorer stays on the cheap default unless `explorerModel` is set.
   */
  model?: string;
  explorerModel?: string;
  plannerModel?: string;
  runnerModel?: string;
}

export interface McpResolvedLlm {
  provider: string;
  explorer: string;
  planner: string;
  runner: string;
}

export function hasMcpStartupLlmOptions(opts: McpStartupLlmOptions | undefined): boolean {
  if (!opts) return false;
  return Boolean(
    opts.provider?.trim()
    || opts.baseURL?.trim()
    || opts.model?.trim()
    || opts.explorerModel?.trim()
    || opts.plannerModel?.trim()
    || opts.runnerModel?.trim(),
  );
}

export function isMcpLlmProvider(value: string): value is LLMProvider {
  return (MCP_LLM_PROVIDERS as readonly string[]).includes(value);
}

/**
 * Throw a startup error when MCP LLM flags are invalid.
 * Safe to call with an empty options object.
 */
export function assertMcpStartupLlmOptions(opts: McpStartupLlmOptions = {}): void {
  const provider = opts.provider?.trim();
  if (provider && !isMcpLlmProvider(provider)) {
    throw new Error(
      `Unknown LLM provider "${provider}". Use openai, gemini, anthropic, mistral, groq, or openai_compatible.`,
    );
  }

  const baseURL = opts.baseURL?.trim();
  if (opts.baseURL !== undefined && !baseURL) {
    throw new Error('--base-url requires an http:// or https:// URL.');
  }
  if (baseURL) {
    let parsed: URL;
    try {
      parsed = new URL(baseURL);
    } catch {
      throw new Error(`Invalid --base-url: "${baseURL}".`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`--base-url must be http:// or https:// (got "${parsed.protocol}").`);
    }
    if (provider && provider !== 'openai_compatible') {
      throw new Error('--base-url is only valid with --provider openai_compatible.');
    }
    if (!provider) {
      throw new Error('--base-url requires --provider openai_compatible.');
    }
  }

  for (const [flag, value] of [
    ['--model', opts.model],
    ['--explorer-model', opts.explorerModel],
    ['--planner-model', opts.plannerModel],
    ['--runner-model', opts.runnerModel],
  ] as const) {
    if (value !== undefined && !value.trim()) {
      throw new Error(`${flag} requires a model id.`);
    }
  }
}

function withBaseURL(config: LLMConfig, baseURL: string | undefined): LLMConfig {
  if (!baseURL) return config;
  return { ...config, baseURL };
}

function applyRoleOverrides(
  config: MonkeyLLMConfig,
  opts: McpStartupLlmOptions,
): MonkeyLLMConfig {
  const explorerModel = opts.explorerModel?.trim();
  const plannerModel = opts.plannerModel?.trim();
  const runnerModel = opts.runnerModel?.trim();
  const runner = config.runner ?? config.planner;
  return {
    explorer: explorerModel ? { ...config.explorer, model: explorerModel } : config.explorer,
    planner: plannerModel ? { ...config.planner, model: plannerModel } : config.planner,
    runner: runnerModel ? { ...runner, model: runnerModel } : runner,
    triager: config.triager,
  };
}

/**
 * Build the Monkey LLM config for an MCP server process.
 *
 * When no startup provider/model options are set, this calls
 * `auto({ quality: 'balanced' })` so injected `deps.autoLLMConfig` keeps
 * working and zero-flag behavior stays unchanged.
 */
export function resolveMcpLlmConfig(
  opts: McpStartupLlmOptions = {},
  auto: typeof autoLLMConfig = autoLLMConfig,
): MonkeyLLMConfig {
  assertMcpStartupLlmOptions(opts);

  if (!hasMcpStartupLlmOptions(opts)) {
    return auto({ quality: 'balanced' });
  }

  const provider = opts.provider?.trim() as LLMProvider | undefined;
  const model = opts.model?.trim();
  const baseURL = opts.baseURL?.trim();

  let config: MonkeyLLMConfig;
  if (provider) {
    const cheap = CHEAP_FAST_MODEL[provider];
    const plannerDefault = SMART_MODEL[provider];
    const base: LLMConfig = {
      provider,
      ...(baseURL ? { baseURL } : {}),
    };
    config = {
      explorer: { ...base, model: cheap },
      planner: { ...base, model: model || plannerDefault },
      runner: { ...base, model: model || cheap },
    };
  } else {
    config = auto({ quality: 'balanced' });
    if (model) {
      config = {
        ...config,
        planner: { ...config.planner, model },
        runner: { ...(config.runner ?? config.planner), model },
      };
    }
    if (baseURL) {
      config = {
        explorer: withBaseURL(config.explorer, baseURL),
        planner: withBaseURL(config.planner, baseURL),
        runner: withBaseURL(config.runner ?? config.planner, baseURL),
        triager: config.triager ? withBaseURL(config.triager, baseURL) : undefined,
      };
    }
  }

  return applyRoleOverrides(config, opts);
}

function modelId(config: LLMConfig | undefined, fallback: LLMConfig): string {
  const resolved = config ?? fallback;
  return resolved.model || CHEAP_FAST_MODEL[resolved.provider];
}

/** Provider and model ids only. Never includes API keys. */
export function summarizeMcpLlm(config: MonkeyLLMConfig): McpResolvedLlm {
  return {
    provider: config.explorer.provider,
    explorer: modelId(config.explorer, config.explorer),
    planner: modelId(config.planner, config.planner),
    runner: modelId(config.runner, config.planner),
  };
}

/**
 * Whether the selected provider can run. Keys come from the environment.
 * `openai_compatible` needs a base URL from `--base-url` or
 * `OPENAI_COMPATIBLE_BASE_URL`; the API key is optional.
 */
export function mcpProviderHasCredentials(
  provider: LLMProvider,
  baseURL?: string,
): boolean {
  switch (provider) {
    case 'gemini':
      return Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
    case 'openai':
      return Boolean(process.env.OPENAI_API_KEY);
    case 'anthropic':
      return Boolean(process.env.ANTHROPIC_API_KEY);
    case 'mistral':
      return Boolean(process.env.MISTRAL_API_KEY);
    case 'groq':
      return Boolean(process.env.GROQ_API_KEY);
    case 'openai_compatible':
      return Boolean(baseURL?.trim() || process.env.OPENAI_COMPATIBLE_BASE_URL);
    default: {
      const exhaustive: never = provider;
      return Boolean(exhaustive);
    }
  }
}

export function mcpMissingProviderMessage(provider: LLMProvider): string {
  switch (provider) {
    case 'gemini':
      return 'No LLM API key configured for gemini. Set GEMINI_API_KEY or GOOGLE_API_KEY in the MCP server env block.';
    case 'openai':
      return 'No LLM API key configured for openai. Set OPENAI_API_KEY in the MCP server env block.';
    case 'anthropic':
      return 'No LLM API key configured for anthropic. Set ANTHROPIC_API_KEY in the MCP server env block.';
    case 'mistral':
      return 'No LLM API key configured for mistral. Set MISTRAL_API_KEY in the MCP server env block.';
    case 'groq':
      return 'No LLM API key configured for groq. Set GROQ_API_KEY in the MCP server env block.';
    case 'openai_compatible':
      return 'openai_compatible requires --base-url or OPENAI_COMPATIBLE_BASE_URL. Set OPENAI_COMPATIBLE_API_KEY when the endpoint needs a key.';
    default: {
      const exhaustive: never = provider;
      return String(exhaustive);
    }
  }
}
