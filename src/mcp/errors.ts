/**
 * Structured error codes for the monkeytester MCP server.
 */

export type McpErrorCode =
  | 'no_llm_key'
  | 'chromium_missing'
  | 'unreachable_url'
  | 'run_in_progress'
  | 'timeout'
  | 'bad_args';

export class McpToolError extends Error {
  readonly code: McpErrorCode;

  constructor(code: McpErrorCode, message: string) {
    super(message);
    this.name = 'McpToolError';
    this.code = code;
  }
}

export const CHROMIUM_MISSING_MESSAGE =
  'Chromium is not installed. Run `npx playwright install chromium` in the project, then retry.';

export const NO_LLM_KEY_MESSAGE =
  'No LLM API key configured. Set one of GEMINI_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, '
  + 'MISTRAL_API_KEY, GROQ_API_KEY, or OPENAI_COMPATIBLE_BASE_URL in the MCP server env block.';

/**
 * Map any thrown error from the engine, Playwright, or filesystem into a
 * structured MCP error code + concise message.
 */
export function classifyMcpError(err: unknown): { code: McpErrorCode; message: string } {
  if (err instanceof McpToolError) {
    return { code: err.code, message: err.message };
  }

  const msg = err instanceof Error ? err.message : String(err);

  if (
    /Executable doesn't exist|Please run the following command to download new browsers|playwright install/i.test(msg)
  ) {
    return { code: 'chromium_missing', message: CHROMIUM_MISSING_MESSAGE };
  }

  if (
    /No LLM provider|API key|GEMINI_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY/i.test(msg)
  ) {
    return { code: 'no_llm_key', message: NO_LLM_KEY_MESSAGE };
  }

  if (
    (err instanceof Error && err.name === 'AbortError')
    || /timed out|timeout|aborted|cancelled/i.test(msg)
  ) {
    return { code: 'timeout', message: msg || 'The run timed out before finishing.' };
  }

  if (
    /ERR_CONNECTION_REFUSED|ECONNREFUSED|ENOTFOUND|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_TIMED_OUT|net::ERR_|loaded no pages/i.test(msg)
  ) {
    return { code: 'unreachable_url', message: msg };
  }

  return { code: 'bad_args', message: msg };
}
