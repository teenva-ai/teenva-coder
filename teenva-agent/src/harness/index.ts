export type {
	HarnessRunOptions,
	HarnessScorecard,
	HarnessTask,
	JudgeResult,
	JudgeSpec,
	JudgeType,
	JudgeRole,
	HarnessKnowledgeMode,
	HarnessKnowledgeOptions,
	KnowledgeRunInfo,
	KnowledgeScoreSummary,
	FailureLabel,
	ToolStep,
	TaskRunResult,
} from './types.ts';
export { scriptModel } from './script-model.ts';
export { hasToolOrder, labelFailures, replayVerification } from './failures.ts';
export { runJudges } from './judges.ts';
export { buildPassesJudge, detectBuildCommand, fakeBuildRunner, firstErrorLines, hostBuildRunner, runBuildCheck, tempDirBuildRunner, type BuildCheckResult, type BuildRunner } from './build-judge.ts';
export { aggregateScores, formatScorePercent } from './score.ts';
export { reportJson, reportMarkdown } from './report.ts';
export { liveHarnessEnabled, runHarness, runHarnessTask } from './runner.ts';
export { builtinHarnessTasks, liveBrowserHarnessTask } from './tasks.ts';
export { attachFakeBrowser, taskNeedsBrowser } from './fake-browser.ts';
export { loadHarnessTasks, parseHarnessTask } from './loader.ts';
export { liveHarnessConfig, liveHarnessModel, type LiveHarnessConfig } from './live.ts';
export { writeHarnessReports } from './write-report.ts';
export { HARNESS_TOOL_DEFINITIONS, HARNESS_TOOL_NAMES } from './tool-definitions.ts';
export { compileJudgePattern, contextPathsFromSteps, contextScores, globToRegExp } from './judges.ts';
export { collectKnowledgeInfo, emptyKnowledgeInfo, recordRequests, systemKnowledgeTokens } from './knowledge-info.ts';
export {
	DEFAULT_DECISION_GATE,
	classifyToolStep,
	evaluateDecisionGate,
	exportSuccessfulTraces,
	tracesToJsonl,
	writeDecisionGateArtifacts,
	type DecisionGateThresholds,
	type DecisionGateVerdict,
	type TraceExportLine,
	type TraceKind,
} from './decision-gate.ts';
