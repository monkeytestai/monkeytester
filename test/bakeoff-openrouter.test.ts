import { describe, expect, it } from 'vitest';
import {
  OPENROUTER_BASE_URL,
  XAI_BASE_URL,
  parseBakeoffModel,
  parseRoutingFlag,
  resolveBakeoffRoute,
  toOpenRouterSlug,
} from '../scripts/bakeoff-route.js';

describe('bake-off routing flags and model prefixes', () => {
  it('parses --routing and provider:model prefixes', () => {
    expect(parseRoutingFlag(undefined)).toBe('auto');
    expect(parseRoutingFlag('openrouter')).toBe('openrouter');
    expect(() => parseRoutingFlag('both')).toThrow(/auto, direct, or openrouter/);
    expect(parseBakeoffModel('openrouter:openai/gpt-5')).toMatchObject({
      force: 'openrouter',
      model: 'openai/gpt-5',
    });
    expect(parseBakeoffModel('anthropic:claude-sonnet-4-5')).toMatchObject({
      force: 'anthropic',
      model: 'claude-sonnet-4-5',
    });
    expect(parseBakeoffModel('xai:grok-4')).toMatchObject({ force: 'xai', model: 'grok-4' });
  });

  it('maps bare ids onto OpenRouter slugs', () => {
    expect(toOpenRouterSlug('gpt-5')).toBe('openai/gpt-5');
    expect(toOpenRouterSlug('claude-sonnet-4-5')).toBe('anthropic/claude-sonnet-4.5');
    expect(toOpenRouterSlug('gemini-2.5-flash')).toBe('google/gemini-2.5-flash');
    expect(toOpenRouterSlug('grok-3-mini')).toBe('x-ai/grok-3-mini');
    expect(toOpenRouterSlug('llama-3.3-70b-versatile')).toBe('meta-llama/llama-3.3-70b-instruct');
    expect(toOpenRouterSlug('deepseek/deepseek-chat')).toBe('deepseek/deepseek-chat');
    expect(toOpenRouterSlug('qwen-2.5-72b-instruct')).toBe('qwen/qwen-2.5-72b-instruct');
  });
});

describe('direct provider keys', () => {
  it('routes OpenAI, Anthropic, Gemini, Groq, Mistral, and xAI through their own keys', () => {
    expect(resolveBakeoffRoute('gpt-5', 'direct', { OPENAI_API_KEY: 'oa' }).llm.planner).toMatchObject({
      provider: 'openai',
      model: 'gpt-5',
      apiKey: 'oa',
    });
    expect(resolveBakeoffRoute('claude-sonnet-4-5', 'direct', { ANTHROPIC_API_KEY: 'an' }).llm.planner).toMatchObject({
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      apiKey: 'an',
    });
    expect(resolveBakeoffRoute('gemini-2.5-flash', 'direct', { GEMINI_API_KEY: 'gm' }).llm.planner).toMatchObject({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      apiKey: 'gm',
    });
    expect(resolveBakeoffRoute('gemini-2.5-pro', 'auto', { GOOGLE_API_KEY: 'gg' }).llm.planner.apiKey).toBe('gg');
    expect(resolveBakeoffRoute('llama-3.3-70b-versatile', 'direct', { GROQ_API_KEY: 'gq' }).llm.planner).toMatchObject({
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
    });
    expect(resolveBakeoffRoute('mistral-small-latest', 'direct', { MISTRAL_API_KEY: 'mi' }).llm.planner.provider).toBe('mistral');
    const xai = resolveBakeoffRoute('grok-4', 'direct', { XAI_API_KEY: 'xai' });
    expect(xai.llm.planner).toMatchObject({
      provider: 'openai_compatible',
      model: 'grok-4',
      apiKey: 'xai',
      baseURL: XAI_BASE_URL,
    });
  });

  it('strips an OpenRouter slug down to the direct model id', () => {
    const route = resolveBakeoffRoute('openai/gpt-5-mini', 'direct', { OPENAI_API_KEY: 'oa' });
    expect(route.routing).toBe('direct');
    expect(route.plannerModel).toBe('gpt-5-mini');
    expect(resolveBakeoffRoute('anthropic/claude-sonnet-4.5', 'direct', { ANTHROPIC_API_KEY: 'an' }).plannerModel)
      .toBe('claude-sonnet-4-5');
    expect(resolveBakeoffRoute('meta-llama/llama-3.3-70b-instruct', 'direct', { GROQ_API_KEY: 'gq' }).plannerModel)
      .toBe('llama-3.3-70b-versatile');
  });
});

describe('OpenRouter routing', () => {
  it('uses OpenRouter when only OPENROUTER_API_KEY is set', () => {
    const route = resolveBakeoffRoute('openai/gpt-5', 'auto', { OPENROUTER_API_KEY: 'or-key' });
    expect(route.routing).toBe('openrouter');
    expect(route.llm.planner).toMatchObject({
      provider: 'openai_compatible',
      model: 'openai/gpt-5',
      apiKey: 'or-key',
      baseURL: OPENROUTER_BASE_URL,
    });
    expect(route.llm.explorer.baseURL).toBe(OPENROUTER_BASE_URL);
  });

  it('lets OPENAI_COMPATIBLE_BASE_URL override the OpenRouter endpoint', () => {
    const route = resolveBakeoffRoute('anthropic/claude-haiku-4-5', 'openrouter', {
      OPENROUTER_API_KEY: 'or-key',
      OPENAI_COMPATIBLE_BASE_URL: 'https://openrouter.ai/api/v1/',
    });
    expect(route.llm.planner.baseURL).toBe('https://openrouter.ai/api/v1/');
  });

  it('prefers the direct provider key under --routing auto', () => {
    const route = resolveBakeoffRoute('gpt-4o', 'auto', {
      OPENAI_API_KEY: 'oa-key',
      OPENROUTER_API_KEY: 'or-key',
    });
    expect(route.routing).toBe('direct');
    expect(route.llm.planner.provider).toBe('openai');
    expect(route.plannerModel).toBe('gpt-4o');
  });

  it('falls back to OpenRouter under auto when the model provider key is missing', () => {
    const route = resolveBakeoffRoute('anthropic/claude-sonnet-4-5', 'auto', {
      OPENAI_API_KEY: 'oa-key',
      OPENROUTER_API_KEY: 'or-key',
    });
    expect(route.routing).toBe('openrouter');
    expect(route.plannerModel).toBe('anthropic/claude-sonnet-4-5');
    expect(route.llm.explorer.provider).toBe('openai');
  });

  it('forces OpenRouter even when a direct key is present', () => {
    const route = resolveBakeoffRoute('gpt-5', 'openrouter', {
      OPENAI_API_KEY: 'oa-key',
      OPENROUTER_API_KEY: 'or-key',
    });
    expect(route.routing).toBe('openrouter');
    expect(route.plannerModel).toBe('openai/gpt-5');
    expect(route.llm.explorer.apiKey).toBe('or-key');
  });

  it('honours a per-model openrouter: prefix under auto routing', () => {
    const route = resolveBakeoffRoute('openrouter:openai/gpt-5', 'auto', {
      OPENAI_API_KEY: 'oa-key',
      OPENROUTER_API_KEY: 'or-key',
    });
    expect(route.routing).toBe('openrouter');
    expect(route.plannerModel).toBe('openai/gpt-5');
  });

  it('refuses --routing direct when the matching provider key is missing', () => {
    expect(() => resolveBakeoffRoute('claude-haiku-4-5', 'direct', { OPENAI_API_KEY: 'oa' }))
      .toThrow(/direct API key for anthropic/);
  });
});
