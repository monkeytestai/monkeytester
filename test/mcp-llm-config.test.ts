import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertMcpStartupLlmOptions,
  resolveMcpLlmConfig,
  summarizeMcpLlm,
} from '../src/mcp/index.js';

describe('MCP startup LLM config', () => {
  it('keeps autoLLMConfig({ quality: "balanced" }) when no startup options are set', () => {
    const calls: unknown[] = [];
    const config = resolveMcpLlmConfig({}, (opts) => {
      calls.push(opts);
      return {
        explorer: { provider: 'gemini', model: 'gemini-flash-lite-latest' },
        planner: { provider: 'gemini', model: 'gemini-flash-latest' },
        runner: { provider: 'gemini', model: 'gemini-flash-lite-latest' },
      };
    });
    expect(calls).toEqual([{ quality: 'balanced' }]);
    expect(summarizeMcpLlm(config)).toEqual({
      provider: 'gemini',
      explorer: 'gemini-flash-lite-latest',
      planner: 'gemini-flash-latest',
      runner: 'gemini-flash-lite-latest',
    });
  });

  it('routes OpenRouter like monkeytest run: --model sets planner and runner, explorer stays cheap', () => {
    const config = resolveMcpLlmConfig({
      provider: 'openai_compatible',
      baseURL: 'https://openrouter.ai/api/v1',
      model: 'openai/gpt-4o',
    });
    expect(config).toEqual({
      explorer: {
        provider: 'openai_compatible',
        baseURL: 'https://openrouter.ai/api/v1',
        model: 'gpt-4o-mini',
      },
      planner: {
        provider: 'openai_compatible',
        baseURL: 'https://openrouter.ai/api/v1',
        model: 'openai/gpt-4o',
      },
      runner: {
        provider: 'openai_compatible',
        baseURL: 'https://openrouter.ai/api/v1',
        model: 'openai/gpt-4o',
      },
    });
    expect(JSON.stringify(config)).not.toMatch(/apiKey|sk-/i);
  });

  it('routes direct openai and anthropic providers with --model', () => {
    expect(resolveMcpLlmConfig({ provider: 'openai', model: 'gpt-4o' })).toMatchObject({
      explorer: { provider: 'openai', model: 'gpt-4o-mini' },
      planner: { provider: 'openai', model: 'gpt-4o' },
      runner: { provider: 'openai', model: 'gpt-4o' },
    });
    expect(resolveMcpLlmConfig({ provider: 'anthropic', model: 'claude-sonnet-4-5' })).toMatchObject({
      explorer: { provider: 'anthropic', model: 'claude-haiku-4-5' },
      planner: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
      runner: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
    });
  });

  it('applies per-role model overrides after --model', () => {
    const config = resolveMcpLlmConfig({
      provider: 'openai',
      model: 'gpt-4o',
      explorerModel: 'gpt-4.1-mini',
      plannerModel: 'gpt-4.1',
      runnerModel: 'gpt-4o-mini',
    });
    expect(summarizeMcpLlm(config)).toEqual({
      provider: 'openai',
      explorer: 'gpt-4.1-mini',
      planner: 'gpt-4.1',
      runner: 'gpt-4o-mini',
    });
  });

  it('rejects invalid provider and flag combinations', () => {
    expect(() => assertMcpStartupLlmOptions({ provider: 'openrouter' })).toThrow(/Unknown LLM provider/);
    expect(() => assertMcpStartupLlmOptions({ baseURL: 'https://openrouter.ai/api/v1' }))
      .toThrow(/--base-url requires --provider openai_compatible/);
    expect(() => assertMcpStartupLlmOptions({
      provider: 'openai_compatible',
      baseURL: 'ftp://example.com',
    })).toThrow(/http:\/\/ or https:\/\//);
    expect(() => assertMcpStartupLlmOptions({ model: '   ' })).toThrow(/--model requires a model id/);
  });

  it('CLI mcp rejects invalid provider, --api-key, and --base-url without openai_compatible', () => {
    const cli = resolve(process.cwd(), 'src/cli.ts');
    const run = (args: string[]) => spawnSync(
      process.execPath,
      ['--import', 'tsx', cli, 'mcp', ...args],
      { encoding: 'utf8' },
    );

    const unknown = run(['--provider', 'not-a-provider']);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toMatch(/Unknown LLM provider/);

    const apiKey = run(['--api-key', 'sk-secret-must-not-be-logged']);
    expect(apiKey.status).toBe(2);
    expect(apiKey.stderr).toMatch(/Do not pass --api-key/);
    expect(apiKey.stderr).not.toContain('sk-secret-must-not-be-logged');
    expect(apiKey.stdout).not.toContain('sk-secret-must-not-be-logged');

    const baseUrl = run(['--base-url', 'https://openrouter.ai/api/v1']);
    expect(baseUrl.status).toBe(2);
    expect(baseUrl.stderr).toMatch(/--base-url requires --provider openai_compatible/);
  });
});
