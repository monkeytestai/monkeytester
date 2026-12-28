/**
 * Public entry point for @monkeytestai/monkeytester.
 *
 * Consumers should import from here, not from internal subpaths, so we have
 * room to refactor the internals.
 */

export { Monkey, resolveMonkeyOracles } from './monkey.js';
export {
  APPLICATION_CONTEXT_MAX_BYTES,
  ApplicationContextError,
  applicationContextBlock,
  applicationContextReport,
  resolveApplicationContext,
} from './context.js';
export type {
  ApplicationContextReport,
  ApplicationContextSource,
  ResolveApplicationContextInput,
  ResolvedApplicationContext,
} from './context.js';
export type {
  MonkeyConfig,
  ExploreAndPlanOptions,
  ExecuteOptions,
  ExecuteFromPlanOptions,
} from './monkey.js';

export { diffRuns, summariseDiff } from './diff/index.js';
export type {
  RunDiff,
  BugDiffEntry,
  RunDiffStatus,
} from './diff/index.js';

export {
  savePlan,
  loadPlan,
  saveRun,
  loadRun,
  listRuns,
  PLAN_FILE_SCHEMA,
  RUN_FILE_SCHEMA,
} from './persistence/index.js';
export type { StoredPlan, StoredRun } from './persistence/index.js';

export { explore } from './explorer/index.js';
export type { ExploreOptions } from './explorer/index.js';

export { plan, groundedTestPlan } from './planner/index.js';
export type { PlannerOptions } from './planner/index.js';

export { runPlan } from './runner/index.js';
export type { RunnerOptions, RunnerEvent } from './runner/index.js';

export { replayTraces } from './runner/replay.js';
export type { ReplayOptions } from './runner/replay.js';

export { verifyBugs, aggregateVerdict, classifyAttempt, verifyExitCode } from './verify/index.js';
export type { VerifyOptions, VerifyReport, BugVerdict, VerifyAttempt, VerifyVerdict } from './verify/index.js';

export { triage, triagePolished } from './triager/index.js';
export type { TriageOptions } from './triager/index.js';

export {
  AUTOMATION_FAULT_SIGNATURES,
  automationFaultId,
  isAutomationFault,
  isOwnAutomationBug,
  isRealSiteFailureText,
  matchesClientSoftExploratory,
} from './automation/signatures.js';
export type { AutomationFaultSignature, BugText } from './automation/signatures.js';

export {
  alignVerdict,
  attachRunOutcome,
  classifyRunFlows,
  countCapturedScreenshots,
  countPublicScreens,
  deriveRunOutcome,
  reasonForText,
  verdictContradicts,
} from './outcome.js';
export type { DerivedOutcome, OutcomeContext, VerdictFacts } from './outcome.js';

export { ENGINE_VERSION } from './version.js';

export {
  AUTH_PROVIDER_ABI,
  AUTH_PROVIDER_CONTRACT,
  AUTH_PROVIDER_CONTRACT_ID,
  createAuthProvider,
  bindAuthProvider,
  establishFormAuth,
  establishManualAuth,
  establishWithRuntimeProvider,
  createEnvSecretProvider,
  createMemorySecretProvider,
  createRuntimeSessionProvider,
  openFencedContext,
  authBlockedRun,
  decideRerunAuth,
  resolveAuthInvocation,
  readAuthSession,
  writeAuthSession,
  deleteAuthSession,
  defaultSessionPath,
  rejectCredentialArg,
} from './auth/index.js';
export type {
  AuthBindInput,
  AuthLoginPathSource,
  AuthProvider,
  AuthOriginPolicy,
  AuthOutcome,
  AuthPublicMetadata,
  AuthResult,
  AuthSecretProvider,
  AuthStatus,
  AuthStorageState,
  RuntimeAuthProvider,
} from './auth/index.js';

export { createHttpInbox } from './inbox/http.js';
export type { HttpInboxOptions } from './inbox/http.js';
export { loadInboxProvider } from './inbox/load.js';
export { SIGNUP_IDENTITY_NAME } from './signup/detect.js';

export {
  BASIC_PRESET,
  DEPTH_PRESETS,
  applyDepthPreset,
  resolveDepthPreset,
} from './depth.js';
export type { DepthPreset, DepthPresetName, PlanFocus } from './depth.js';

export {
  buildPageCheckFlows,
  isPageCheckFlowId,
  PAGE_CHECK_SPECS,
} from './checks/plan.js';
export type { PageCheckPlan, PageCheckSpec } from './checks/plan.js';

export { MODEL_PRICES, estimateCostUsd, priceForModel } from './llm/prices.js';
export type { ModelPrice, TokenCostStep } from './llm/prices.js';

export { plannerBudgetMs, executionReserveMs, CHECK_EXECUTION_RESERVE_MS, DEFAULT_RUN_BUDGET_MS, REPORT_FINALIZE_RESERVE_MS } from './budget.js';

export { extractOnPageHints, buildPlaybookFlows, isHighInteractionPage, isPlaybookFlowId } from './planner/playbooks.js';
export { observePage, compactStateForPrompt } from './explorer/observe.js';
export { judgeStateDelta, deterministicStateFindings, filterJudgeFindings } from './outcome/stateJudge.js';
export { exploratoryEnabled, exploratoryBudget, isDeniedExploratoryAction, runExploratoryPhase } from './runner/exploratory.js';
export { extractDemoCredentials, resolveCliAuthSecrets, demoLoginAllowed } from './auth/demoCredentials.js';

export {
  PERSONAS,
  DOMAIN_PACKS,
  detectDomains,
  resolvePersona,
  resolvePersonaSelection,
  personaPlannerGuidance,
  personaSummary,
  deterministicSuggestions,
  synthesiseSuggestions,
  parseLlmSuggestions,
  synthesiseSuggestionsDetailed,
  attachPersonaAndSuggestions,
  blockingBugExitCode,
  renderAdvisoryCli,
  renderAdvisoryMarkdown,
  renderAdvisoryHtml,
  renderRunMarkdown,
  renderRunHtml,
} from './persona/index.js';
export type {
  PersonaId,
  PersonaDefinition,
  DomainPackId,
  DomainPack,
  DomainOverride,
  QaSuggestionCategory,
  QaSuggestionPriority,
} from './persona/index.js';

export { valueForInput, numericText } from './runner/actions.js';

export { bugFingerprint, bugMatchesFingerprint } from './diff/index.js';

export {
  fingerprintFailure,
  fingerprintFromParts,
  legacyFingerprint,
  normaliseErrorSignal,
  normaliseLocation,
  normaliseLabel,
  failureCategory,
} from './trace/fingerprint.js';
export type { FingerprintInput } from './trace/fingerprint.js';

export { serializeTrace, serializeTraceStep, bugTracePrefix } from './trace/serialize.js';

export { createLLM } from './llm/index.js';
export type { LLM, GenerateJSONOptions, LLMUsage } from './llm/index.js';

export {
  autoLLMConfig,
  detectProviderFromEnv,
  CHEAP_FAST_MODEL,
  SMART_MODEL,
} from './llm/presets.js';
export type { AutoLLMOptions } from './llm/presets.js';

export { EventBus, noopBus } from './events.js';
export type { LiveEvent, LiveEventType, LiveEventListener, LivePhase } from './events.js';

export type {
  LLMProvider,
  LLMConfig,
  LLMUsageEvent,
  LLMUsageSink,
  MonkeyLLMConfig,
  SiteMap,
  SiteMapPage,
  SiteMapForm,
  SiteMapFormInput,
  SiteMapControl,
  SiteMapInteractive,
  TestPlan,
  TestFlow,
  TestStep,
  FlowKind,
  PageCheck,
  StepResult,
  StepStatus,
  FlowResult,
  FlowStatus,
  RunOutcome,
  OutcomeReason,
  SignupStatus,
  SignupReason,
  SignupCheck,
  OutcomeCheck,
  OutcomeCheckKind,
  FlowAssertion,
  InboxProvider,
  AuthCheck,
  RunResult,
  Suggestion,
  SuggestionKind,
  PersonaSummary,
  QaSuggestion,
  QaSuggestionSource,
  BugReport,
  SeenInFlow,
  AxeRuleFinding,
  BugEvidence,
  BugTrace,
  FlowTrace,
  TraceStep,
  TraceLocator,
  TraceTool,
  TraceLocatorStrategy,
  TraceResolution,
  FingerprintParts,
  ConsoleErrorEvidence,
  NetworkFailureEvidence,
  MonkeyEvent,
} from './types.js';

export {
  createMcpServer,
  startMcpServer,
  McpToolError,
  classifyMcpError,
  canonicalFingerprint,
  buildFixPrompt,
  formatCompactBug,
  formatCompactRunReport,
} from './mcp/index.js';
export {
  assertMcpStartupLlmOptions,
  resolveMcpLlmConfig,
  summarizeMcpLlm,
} from './mcp/index.js';
export type {
  CreateMcpServerOptions,
  McpServerDeps,
  ExecutePipelineInput,
  McpErrorCode,
  CompactBug,
  CompactBugEvidence,
  CompactRunReport,
  SeverityCounts,
  McpStartupLlmOptions,
  McpResolvedLlm,
} from './mcp/index.js';
