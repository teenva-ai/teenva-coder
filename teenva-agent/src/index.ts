export { agentModeFromChatMode, codingAgentMetadata, isTeenvaModelSelection, phaseForMode, teenvaLoopOwnsTurn } from './chat-selection.ts';
export { BackendBoost } from './backend-boost.ts';
export type { BoostFeature, BoostOptions } from './backend-boost.ts';
export * from './coding-intel-client.ts';
export { GUIDANCE_CHAR_CAP, GUIDANCE_FOOTER, KNOWLEDGE_TOPICS, cardProblem, coreCards, findGuidance, findGuidanceCards, formatGuidance, guidanceForError, isKnowledgeCard, loadCardsFile, parseCards, searchCards, setCoreCards } from './knowledge/index.ts';
export type { GuidanceCard, GuidanceResult, KnowledgeCardRecord, ScoredCard } from './knowledge/index.ts';
export { BEST_PRACTICES_TOOL, KNOWLEDGE_PROTOCOL, KNOWLEDGE_PROTOCOL_NO_TOOL, MIN_TURN_FLOOR, approxTokens, buildSystemKnowledge, knowledgeBudgets, normalizeInjectionMode, protocolBlock } from './knowledge/protocol.ts';
export type { KnowledgeBudgets, KnowledgeInjectionMode, SystemKnowledge } from './knowledge/protocol.ts';
export { RulesLedger } from './knowledge/ledger.ts';
export type { LedgerCounters, LedgerSnapshot, ShownVia } from './knowledge/ledger.ts';
export { currentKnowledgeService, setKnowledgeService as setActiveKnowledgeService, setKnowledgeServiceFactory } from './knowledge/provider.ts';
export { KnowledgeSession, classifyTool, fsStackInputs, knowledgeStatePath, knowledgeStateRelative } from './knowledge/session.ts';
export type { KnowledgeSessionOptions, StackInputs, ToolKind, ToolResultInfo } from './knowledge/session.ts';
export { attachGuidance, attachableFile } from './knowledge/attach.ts';
export { TURN_HEADER, TurnKnowledge, classifyPhase, MIN_ROOM_TOKENS, preRetrievalCap, renderTurnBlock, shouldQueryTurn, startTurnQuery, turnRoom, TURN_WINDOW_SHARE } from './knowledge/turn.ts';
export type { TurnBlock } from './knowledge/turn.ts';
export { FINISH_CHECK_MAX_LINES, buildFinishChecklist } from './knowledge/finish-check.ts';
export {
	decisionExemplarsEnabled,
	listDecisionExemplars,
	maybeDecisionExemplarBlock,
	renderDecisionExemplar,
	selectDecisionExemplar,
} from './knowledge/decision-exemplars.ts';
export type { DecisionExemplar } from './knowledge/decision-exemplars.ts';
export { DetectorSession, fixtureProblems, formatFindings, globMatch, scanFile, scanText } from './knowledge/detectors/run.ts';
export type { DetectorFinding } from './knowledge/detectors/run.ts';
export type { CodingAgentMetadata } from './chat-selection.ts';
export { chunkSource, describeSearchIndex, emptyStoredIndex, parseStoredIndex, queryLooksLikeQuestion, rankChunks, resolveSearchKind, searchIndexFromStored, serializeStoredIndex, trustedIndex, upsertStoredFile, withEmbeddings } from './search-index.ts';
export type { SearchChunk, SearchIndex, StoredSearchIndex } from './search-index.ts';
export { EMBED_DIMS, LOCAL_EMBEDDER } from './search-index.ts';
export {
	CODE_INDEX_DB_NAME,
	CODE_INDEX_DIR,
	CODE_INDEX_EMBEDDER,
	CODE_INDEX_NEURAL_EMBEDDER,
	CODE_INDEX_SCHEMA_VERSION,
	CODE_INDEX_WIRE_VERSION,
	CodeIndexStore,
	NEURAL_EMBED_DIMS,
	NEURAL_EMBEDDER,
	VECTOR_DB_NAME,
	VectorStore,
	codeIndexDbPath,
	configureEmbedder,
	contentHash,
	createEmbedder,
	ensureTreeSitter,
	extractFile,
	extractFileAsync,
	extractImports,
	extractWithTreeSitter,
	capOutput,
	formatArchitecture,
	localArchitectureSummary,
	parseArchitectureSummary,
	pickArchitectureSummary,
	formatCallees,
	formatCallers,
	formatDatabase,
	formatDefinitions,
	formatEndpoints,
	formatEnvUsage,
	formatOutline,
	formatPackages,
	formatReach,
	formatReferences,
	formatSchema,
	formatSqlite,
	generatedReason,
	introspectSqlite,
	DEFAULT_MAX_TABLES,
	dbSecretKey,
	describeConnection,
	introspectDatabase,
	introspectMysql,
	introspectPostgres,
	isLoopbackHost,
	parseDbUrl,
	resolveTls,
	scrubDbError,
	isGeneratedPath,
	loadIgnoreFromFiles,
	normalizeSymbolKind,
	collapseHits,
	demoteRelated,
	reciprocalRankFusion,
	recordRetrievalLatency,
	shouldExcludePath,
	summarizeLatencies,
	toWireFile,
	createLocalEmbedder,
	localModelReady,
	installDownloadActive,
	installModel,
	installFromFolder,
	readInstallProgress,
	ByteRate,
	formatByteSize,
	formatDownloadSpeed,
	removeModel,
	modelInstalled,
	platformSupported,
	runEmbedQueue,
	SCAVENGE_MODEL_ID,
	SCAVENGE_DIMS,
	vectorDbPath,
	vscodeExcludeGlob,
	hitExcerpt,
	packContext,
	EXPLORE_DEFAULT_BUDGET,
	exploreCode,
} from './code-index/index.ts';
export type { ExploreDeps, ExploreResult, OutlineLine, PackResult } from './code-index/index.ts';
export type {
	CollapsedHit,
	CollapseOptions,
	CodeIndexHit,
	DbDriver,
	DbEngine,
	DbStructure,
	DbTable,
	DbTls,
	ParsedDbUrl,
	CodeIndexQueryResult,
	CodeIndexUpsertResult,
	ArchitectureFacts,
	ArchitectureInfo,
	ArchitectureSummary,
	RemoteArchitectureSummary,
	CodeIntel,
	DefinitionHit,
	EndpointInfo,
	OutlineSymbol,
	ReferenceHit,
	TableInfo,
	Embedder,
	ExtractedFile,
	ExtractParser,
	IgnoreSet,
	RetrievalLatencySample,
} from './code-index/index.ts';
export { CHECKLIST_RENDER_CAP, REVIEW_CHECKLIST, REVIEW_DEFS, SECURITY_CHECKLIST, SECURITY_DEFS, SOLID_CHECKLIST, SOLID_DEFS, UI_CONSISTENCY_CHECKLIST, UI_CONSISTENCY_DEFS, checklistFromService, formatSecuritySkillChecks, formatSolidSkillChecks, renderChecklist, renderReviewChecklist, renderSecurityChecklist, renderSolidChecklist, renderUiConsistencyChecklist } from './review-checklists.ts';
export type { ChecklistDef, ChecklistItem, ChecklistRuleSource, SecurityChecklistDef, SecurityChecklistItem } from './review-checklists.ts';
export { filesToRestore } from './checkpoint.ts';
export type { CheckpointFile } from './checkpoint.ts';
export { assembleContext, buildCompactOutline, buildRepoMap, comparePaths, comparePathsByDepth, globMatches, matchingGlobRules } from './context.ts';
export type { ContextSource, GraphArchitecture, ScanCoverage, TeenvaContext, WorkspaceListing } from './context.ts';
export {
	aggregateScores,
	builtinHarnessTasks,
	liveBrowserHarnessTask,
	formatScorePercent,
	liveHarnessEnabled,
	reportJson,
	reportMarkdown,
	runHarness,
	runHarnessTask,
	scriptModel,
} from './harness/index.ts';
export type {
	HarnessRunOptions,
	HarnessScorecard,
	HarnessTask,
	JudgeResult,
	JudgeSpec,
	TaskRunResult,
} from './harness/index.ts';
export { createChatCompletionsModel, teenvaProfile } from './chat-completions.ts';
export { prepareCloudRun } from './cloud.ts';
export { DiskHost } from './disk-host.ts';
export { parseAllowlist, parseSchedule, scheduleBlockReason } from './schedule.ts';
export { compactionBudget, estimateTokens, INPUT_WINDOW, parseCompactCommand, parseSessionLog, SESSION_SUMMARY_PREFIX, sessionLogPath, sessionLogRelative } from './compaction.ts';
export { architectureCachePath, designSpecPath, isWorkspaceStatePath, planFilePath, scheduleFilePath, sessionMetricsPath, teenvaHome, workspaceAudioDir, workspaceIndexDir, workspaceSessionsDir, workspaceStateDir, workspaceStateId } from './workspace-state.ts';
export { inspectRepeatedCall, toolCallSignature } from './loop-detection.ts';
export { MemoryHost } from './memory-host.ts';
export { goalFromPrompt, goalPrompt } from './goals.ts';
export { consultHook, interpretHookStdout } from './hooks.ts';
export type { HookDecision, HookEvent, HookHandler, HookRequest } from './hooks.ts';
export { planModeBlockReason, terminalNeedsApproval } from './plan-guard.ts';
export { probeModel } from './probe.ts';
export type { ModelProbe } from './probe.ts';
export { detectPlatform, findOnPath, platformMetadata, platformNote, shellKind } from './platform-info.ts';
export type { PlatformInfo, ShellKind } from './platform-info.ts';
export { OUTPUT_CAP_OVERLAY, OUTPUT_LIMIT_NUDGE, SYSTEM_PROMPT, buildSystemPrompt } from './prompt.ts';
export { allocateSessionId, claimSession, releaseSession } from './isolation.ts';
export { appendMemory, readMemories, readMemoriesForTask, selectMemories, memoryRankEnabled } from './memories.ts';
export { runAgent } from './runtime.ts';
export { SteerQueue } from './steer.ts';
export { SubagentRegistry } from './subagents.ts';
export { redactSecrets } from './secrets.ts';
export { TOOL_DEFINITIONS } from './tool-definitions.ts';
export { ToolResultCache } from './tool-cache.ts';
export { ModelError } from './types.ts';
export type {
	AgentMode,
	AgentModel,
	Diagnostic,
	GlobRule,
	Goal,
	GoalCheck,
	Message,
	ModelProfile,
	ModelRequest,
	ModelResponse,
	RunOptions,
	RunResult,
	Skill,
	StopReason,
	TeenvaHost,
	ToolDefinition,
	ToolEvent,
} from './types.ts';
// Static analysis over the local code index (worker CS): patterns, quality, docs sync, refactor signals.
export { MAX_PATTERN_LINES, collectPatternFacts, detectPatterns, patternLinesFromIndex, patternLinesFromPaths } from './code-index/patterns.ts';
export type { PatternFacts, PatternFinding, PatternReport } from './code-index/patterns.ts';
export {
	QualityBaseline,
	captureQualityBaseline,
	checkQuality,
	findingsFor,
	measureFile,
	qualityBaselineFor,
	qualityGate,
} from './code-index/quality.ts';
export type { QualityContext, QualityFinding, QualityMetric, QualityOptions, QualityReport } from './code-index/quality.ts';
export { apiBaselineFor, captureApiSnapshot, checkDocsSync, docsSyncHasFindings, ensureApiBaseline, setApiBaseline } from './code-index/docs-sync.ts';
export type { ApiSnapshot, DocsSyncContext, DocsSyncReport } from './code-index/docs-sync.ts';
export { localRefactorSignals } from './code-index/refactor-signals.ts';
export type { LocalRefactorSignals } from './code-index/refactor-signals.ts';
export type { IndexReader } from './code-index/analysis-paths.ts';
export { formatDocsSync, formatQuality, formatRefactorSignals } from './code-index/intel-format.ts';
// Per-task prompt trim (6.2.F3): classify small versus open-ended requests, compact the repo map, rules and skill list.
export { TrimSessionMemo, classifyTask, compactRepoMap, compactSkillCatalog, promptTrimEnabled, trimContextForTask, trimRules } from './prompt-trim.ts';
export type { TaskClassification, TaskSize, TrimTurnInput, TrimmableContext } from './prompt-trim.ts';
// Stale-reference check after a rename (6.3.F3).
export { RenameLedger, StaleRenameGuard, acknowledgedKept, detectRenames, scanStaleReferences, staleReferenceNudge } from './rename-check.ts';
export type { DetectedRename, EditRecord, StaleHit } from './rename-check.ts';
// Written-then-run script scan (6.4.F3 part 2).
export { MAX_LEDGER_ENTRIES, MAX_SCRIPT_BYTES, ScriptLedger, detectScriptRuns, judgeScriptText, looksLikeScript, recordTerminalWrites, recordToolWrite, scriptRunBoundaryReason, scriptScanEnabledByEnv, stripHeredocBodies, terminalWrites } from './script-ledger.ts';
export type { JudgeScriptInput, LedgerEntry, RunKind, ScriptRunDeps, TerminalWrite } from './script-ledger.ts';
// Shell AST pass of the workspace boundary (6.4.F3, part 1).
export { parseDoubleQuoted, parseShell, ShellParseError } from './shell-parse.ts';
export type { Script as ShellScript } from './shell-parse.ts';
export { judgeCommandAst } from './shell-ast.ts';
export { shellAstEnabled } from './workspace-boundary.ts';
export { createHttpMemoryClient, mergeMemories, memorySyncEnabled, repoIdForWorkspace, syncMemories, syncMemoriesFromRemote } from './memory-sync.ts';
export type { MemorySyncClient, SyncResult } from './memory-sync.ts';
export { acquireEditSlot, collectEditChanges, editSubagentsEnabled, planPatchApply, releaseEditSlot } from './edit-subagent.ts';
export type { EditFileChange, EditSubagentResult } from './edit-subagent.ts';
// Open todos at finish and terminal side effects of a checkpoint restore (6.9.F2, 6.8.F3).
export { openTodos, openTodosNudge, openTodosWarning } from './todo-check.ts';
export type { TodoLike } from './todo-check.ts';
export { classifyTerminalCommand, findNewWorkspaceFiles, restoreSideEffectWarning, sideEffectsOf } from './side-effects.ts';
export type { SideEffect, SideEffectKind, TerminalRun } from './side-effects.ts';
export { restoreNotice } from './checkpoint.ts';
export { autoReviewThreshold, DEFAULT_AUTO_REVIEW_FILES } from './auto-review.ts';
export { DELEGATION_NOTE, delegationNote, delegationNoteEnabled, workingStyleNote } from './working-style.ts';
export { BROAD_ANALYSIS_NUDGE, BROAD_ANALYSIS_STEPS, broadAnalysisNudge, isBroadAnalysis } from './request-kind.ts';
export { isResearchSubagent, isResearchSubagentCall, researchSubagentBlock, SubagentBudget, subagentKind } from './subagent-budget.ts';
export { subagentHandoff, subagentHandoffText, subagentMemoryKey, subagentTaskFallback } from './subagent-memory.ts';
export { CAP_RETRIES, IDENTICAL_READ_LIMIT, READ_SEARCH_PER_REPLY, READ_SEARCH_SKIPPED, identicalReadSearch, isReadOrSearchTool, overThinkingCap, readSearchOverflow, replyCapKind, thinkingCapNudge, thinkingCapStop } from './reply-limits.ts';
export { ACTIVITY_MAX_AGE_MS, activityDraft, activityLogPath, activityTarget, appendActivity, cleanupActivityLogs, readActivityLog } from './activity-log.ts';
export type { ActivityLine } from './activity-log.ts';
export { asksHowWorkWasDone, asksToContinue, carryFromSnapshot, fileHash, formatCarryOver, hashesFromFiles, validityOf } from './carry-over.ts';
export { RESEARCH_PROMPT, RESEARCH_TOOLS, isResearchTool, researchToolsOnly, shortenToolDescription, withShortToolDescriptions } from './research-prompt.ts';
export type { WorkingStyleHost } from './working-style.ts';
export {
	DEFAULT_DESIGN_SPEC_PATH,
	designSpecFinishNote,
	isUiPath,
	isVerifyNudge,
	runDesignSpecCheck,
	verifyNudgeEnabledByEnv,
} from './verification.ts';
export type { DesignSpecCheckResult, DesignSpecCheckStatus } from './verification.ts';
export { COMMIT_TYPES, proposeCommitMessage, validateConventionalCommit } from './commit-message.ts';
export { buildTestArgv, mapTests, runTestsTool, summarizeOutput } from './test-tool.ts';
// Accessibility checks with axe-core and the prompt rule (5.5.F2).
export { a11yAuditEnabled, AXE_DEFAULT_TAGS, AXE_PAGE_RUNNER, AXE_RUN_SNIPPET, buildAxeRunSnippet, findAxeScriptPath, formatAxeResults, normalizeAxeTags, runA11yAudit, summarizeAxeViolations } from './a11y.ts';
export type { A11ySessionLike, AxeSnippetOptions, AxeSummary, AxeViolation } from './a11y.ts';
export { A11Y_NOTE } from './ui-guidance-a11y.ts';
export {
	SIMILARITY_THRESHOLD,
	buildComponentCatalog,
	catalogFromIndex,
	componentReuseEnabled,
	componentSignature,
	componentSymbols,
	extractComponents,
	filterCatalog,
	findSimilarComponents,
	formatComponentCatalog,
	isReuseExemptPath,
	newComponentFromWrite,
	newFilesFromToolCall,
	nameSimilarity,
	reuseNudge,
} from './components.ts';
export type { CatalogEntry, CatalogFileInput, ComponentFramework, ExtractedComponent, IndexRows, NewComponent, SimilarComponent } from './components.ts';
export { findComponentsTool, workspaceComponentCatalog } from './components-tool.ts';
export {
	buildDesignSystemBlock,
	designSystemEnabled,
	detectDesignSystem,
	extractDesignTokens,
	formatDesignSystemBlock,
	isDesignTokenPath,
	tokenSymbols,
} from './design-tokens.ts';
export type { DesignFramework, DesignSystem, DesignToken, TokenType } from './design-tokens.ts';
export { formatTokenLint, lintTokenUsage, uiLintEnabled } from './token-lint.ts';
export type { LintToken, TokenLintIssue, TokenLintKind, TokenLintOptions } from './token-lint.ts';
export { uiLintTool, workspaceDesignTokens } from './ui-lint-tool.ts';
export { UI_TOKEN_NOTE } from './ui-guidance.ts';
