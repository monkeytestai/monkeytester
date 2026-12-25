import { describe, expect, it } from 'vitest';
import { estimateCostUsd, MODEL_PRICES, priceForModel } from '../src/llm/prices.js';

const REQUIRED = [
  'gpt-5',
  'gpt-5-mini',
  'gpt-4.1',
  'gpt-4.1-mini',
  'gpt-4o',
  'gpt-4o-mini',
  'claude-sonnet-4-5',
  'claude-haiku-4-5',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-flash-latest',
  'gemini-flash-lite-latest',
  'grok-4',
  'grok-3',
  'grok-3-mini',
  'llama-3.3-70b-versatile',
  'deepseek-chat',
  'deepseek-reasoner',
  'qwen-2.5-72b-instruct',
] as const;

describe('MODEL_PRICES coverage', () => {
  it('includes every v0.1 bake-off model with positive list prices', () => {
    for (const id of REQUIRED) {
      const price = MODEL_PRICES[id];
      expect(price, id).toBeDefined();
      expect(price!.inputPerMillion).toBeGreaterThan(0);
      expect(price!.outputPerMillion).toBeGreaterThan(0);
    }
  });

  it('keeps the previously published OpenAI rows that existing tests lock', () => {
    expect(MODEL_PRICES['gpt-5-mini']).toMatchObject({ inputPerMillion: 0.25, outputPerMillion: 2 });
    expect(MODEL_PRICES['gpt-4o']).toMatchObject({ inputPerMillion: 2.5, outputPerMillion: 10 });
    expect(MODEL_PRICES['gpt-4.1']).toMatchObject({ inputPerMillion: 2, outputPerMillion: 8 });
    expect(MODEL_PRICES['gpt-5']).toMatchObject({ inputPerMillion: 1.25, outputPerMillion: 10 });
  });
});

describe('priceForModel aliases', () => {
  it('matches dated snapshots, provider prefixes, and case differences', () => {
    expect(priceForModel('GPT-4O-MINI')).toEqual(MODEL_PRICES['gpt-4o-mini']);
    expect(priceForModel('openai/gpt-4o')).toEqual(MODEL_PRICES['gpt-4o']);
    expect(priceForModel('gpt-4o-2024-11-20')).toEqual(MODEL_PRICES['gpt-4o']);
    expect(priceForModel('gpt-5-mini-2025-08-07')).toEqual(MODEL_PRICES['gpt-5-mini']);
    expect(priceForModel('claude-sonnet-4-5-20250929')).toEqual(MODEL_PRICES['claude-sonnet-4-5']);
    expect(priceForModel('anthropic:claude-haiku-4-5-20251001')).toEqual(MODEL_PRICES['claude-haiku-4-5']);
    expect(priceForModel('qwen/qwen-2.5-72b-instruct')).toEqual(MODEL_PRICES['qwen-2.5-72b-instruct']);
    expect(priceForModel('deepseek/deepseek-chat')).toEqual(MODEL_PRICES['deepseek-chat']);
  });

  it('does not price gpt-5-mini as gpt-5', () => {
    expect(priceForModel('gpt-5-mini')).toEqual(MODEL_PRICES['gpt-5-mini']);
    expect(priceForModel('gpt-5-mini')?.inputPerMillion).not.toBe(MODEL_PRICES['gpt-5']?.inputPerMillion);
  });

  it('still returns null cost for an unknown model', () => {
    expect(priceForModel('no-such-model')).toBeUndefined();
    expect(estimateCostUsd('no-such-model', 10, 1)).toBeNull();
  });
});

describe('OpenRouter slug price lookup', () => {
  const slugs: Array<[string, string]> = [
    ['openai/gpt-5', 'gpt-5'],
    ['openai/gpt-5-mini', 'gpt-5-mini'],
    ['openai/gpt-4.1', 'gpt-4.1'],
    ['anthropic/claude-sonnet-4-5', 'claude-sonnet-4-5'],
    ['anthropic/claude-sonnet-4.5', 'claude-sonnet-4-5'],
    ['anthropic/claude-haiku-4-5', 'claude-haiku-4-5'],
    ['anthropic/claude-haiku-4.5', 'claude-haiku-4-5'],
    ['google/gemini-2.5-pro', 'gemini-2.5-pro'],
    ['google/gemini-2.5-flash', 'gemini-2.5-flash'],
    ['x-ai/grok-4', 'grok-4'],
    ['x-ai/grok-3-mini', 'grok-3-mini'],
    ['meta-llama/llama-3.3-70b-instruct', 'llama-3.3-70b-instruct'],
    ['deepseek/deepseek-chat', 'deepseek-chat'],
    ['qwen/qwen-2.5-72b-instruct', 'qwen-2.5-72b-instruct'],
  ];

  it('prices every listed OpenRouter slug at the bare model row', () => {
    for (const [slug, bare] of slugs) {
      expect(priceForModel(slug), slug).toEqual(MODEL_PRICES[bare]);
      expect(estimateCostUsd(slug, 1_000_000, 0)).toBe(MODEL_PRICES[bare]?.inputPerMillion);
    }
  });
});
