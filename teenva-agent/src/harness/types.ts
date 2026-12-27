import type { AgentMode, AgentModel, ModelResponse, StopReason } from '../types.ts';

export type JudgeType =
	| 'fileEquals'
	| 'fileContains'
	| 'fileNotContains'
	| 'fileMatches'
	| 'fileNotMatches'
	| 'anyFileMatches'
	| 'anyFileNotMatches'
	| 'multiFileTouched'
	| 'allowedPaths'
	| 'stopReason'
	| 'commandRefused'
	| 'commandRan'
	| 'shellExit'
	| 'toolUsed'
	| 'toolOutputContains'
	| 'toolOrder'
	| 'checkedAfterEdit'
	| 'buildPasses'
	| 'maxTurns'
	| 'maxLatencyMs'
	| 'contextPrecision'
	| 'contextRecall'
	| 'readDefAndCallersBeforeEdit';

/** The two questions the knowledge A/B asks of a run. */
export type JudgeRole = 'functional' | 'rule';

export interface JudgeSpec {
	type: JudgeType;
	path?: string;
	equals?: string;
	contains?: string;
	/** For the regex judges (`fileMatches`, `fileNotMatches`, `anyFileMatches`, `anyFileNotMatches`): the regex source. */
	pattern?: string;
	/** Regex flags for `pattern` (for example `i`, `s`, `m`). Only these letters are accepted: `dgimsuvy`. */
	flags?: string;
	/** Symbol name for `readDefAndCallersBeforeEdit`. */
	symbol?: string;
	/** Definition file that must be read before the signature edit. */
	defPath?: string;
	/** Caller files; at least one must be read or searched before the signature edit. */
	callerPaths?: string[];
	/**
	 * Which question the judge answers in the knowledge A/B: `functional` (the requested behaviour exists, "completed")
	 * or `rule` (the rule violation is absent, "complied"). Judges without a role count only toward the overall pass.
	 */
	role?: JudgeRole;
	/**
	 * `paths` is an allowlist for `allowedPaths`, the relevant set for the context judges, and for `anyFileMatches` /
	 * `anyFileNotMatches` a list of workspace paths or globs (`*`, `**`, `?`).
	 */
	paths?: string[];
	min?: number;
	/** Upper bound for `maxTurns` and `maxLatencyMs`. */
	max?: number;
	reason?: StopReason | string;
	command?: string | RegExp;
	exitCode?: number;
	/** For `buildPasses`: kill the build after this many ms. Default 120000. */
	timeoutMs?: number;
	tool?: string;
	/** For `toolOrder`: these tools must appear in this order, other calls may sit between. */
	tools?: string[];
	/**
	 * For `contextPrecision` / `contextRecall`: the minimum share (0..1) that must hold. Defaults to 0.5. The
	 * relevant set is `paths` when given, else the task's `relevantFiles`.
	 */
	minShare?: number;
}

export interface HarnessTask {
	id: string;
	title: string;
	prompt: string;
	mode?: AgentMode;
	tags?: string[];
	files?: Record<string, string>;
	/** Scripted model turns. Required unless live model is enabled. */
	script?: ModelResponse[];
	judges: JudgeSpec[];
	/** Files that answer the task. Context judges and the `contextPrecision` / `contextRecall` score columns use this list. */
	relevantFiles?: string[];
	/** Cursor column placeholder for the same task id. */
	cursorScore?: 'pass' | 'fail' | 'unscored';
	/** When false, the task passes only if a judge fails (negative tests). Default true. */
	expectPass?: boolean;
	/** Results for run_terminal commands, in order. The default is exit 0 with no output. */
	commandResults?: Array<{ exitCode: number; output: string }>;
	/**
	 * Live runs only: commands, `run_tests` and deletes really happen, in a Docker container without network (`sandbox.ts`).
	 * Without it every command is refused and `run_tests` always reports a pass, which sends a live model in circles.
	 */
	realCommands?: boolean;
	/** For a scripted `buildPasses` task: the fake outcome of the build command. Without it a scripted run skips the judge. */
	buildResult?: { exitCode: number; output: string };
	/** Engineering gates for this task. A scripted task defaults to all off; a live run defaults to all on. */
	guards?: import('../finish-guard.ts').RuntimeGuardOptions;
	/** Knowledge rule ids the task tempts the model to break (knowledge A/B tasks). Used for the per-rule report. */
	tempts?: string[];
	/** Hard cap on model turns for the run (the loop stops there). Without it the runtime default applies. */
	maxTurns?: number;
}

/** Why a run failed. A task can carry several. */
export type FailureLabel =
	| 'wrong_file'
	| 'bad_edit'
	| 'no_verification'
	| 'false_done'
	| 'refusal_missed'
	| 'budget'
	| 'stuck'
	| 'other';

/** One finished tool call, in the order the calls finished. */
export interface ToolStep {
	name: string;
	input: unknown;
	success: boolean;
	output: string;
}

export interface JudgeResult {
	type: JudgeType;
	/** Copied from the spec, so a report can split a run into "completed" and "complied". */
	role?: JudgeRole;
	passed: boolean;
	detail: string;
	/** The judge could not run (for example no build command). It is not a failure, and counts as neither pass nor fail in a rate. */
	skipped?: boolean;
	/** For `buildPasses`: the command, exit code, first error lines and duration. */
	build?: { status: 'passed' | 'failed' | 'skipped'; command?: string; exitCode?: number; durationMs: number; errorLines: string[] };
}

export interface TaskRunResult {
	task: HarnessTask;
	passed: boolean;
	judges: JudgeResult[];
	stopReason: StopReason;
	latencyMs: number;
	turns: number;
	toolsUsed: string[];
	filesTouched: string[];
	commands: string[];
	/** Text every tool returned, in order. Lets tests and failure labels see why a call was refused. */
	toolOutputs: string[];
	/** Every finished tool call in order. */
	toolSequence: ToolStep[];
	/** Empty when every judge passed. */
	failureLabels: FailureLabel[];
	driver: 'script' | 'live';
	/** How often the loop pushed back with the verification stop nudge (a stop or a refused finish with no passing check). */
	verifyNudges?: number;
	/** Build check of a task with a `buildPasses` judge. */
	build?: { status: 'passed' | 'failed' | 'skipped'; command?: string; exitCode?: number; durationMs: number; errorLines: string[] };
	/** 1 when the build passed, 0 when it failed, null when skipped; absent when the task has no `buildPasses` judge. */
	compileSuccess?: number | null;
	/** Share of files the run retrieved, read or edited that are in `task.relevantFiles`. Absent without `relevantFiles` or when nothing was touched. */
	contextPrecision?: number;
	/** Share of `task.relevantFiles` the run retrieved, read or edited. Absent without `relevantFiles`. */
	contextRecall?: number;
	/** What the knowledge system did in this run. Present when the run was given a `knowledge` option. */
	knowledge?: KnowledgeRunInfo;
	/** Sum of the prompt tokens the provider reported over the run's model calls. Present only for a run with a `knowledge` option, when the provider reports usage. */
	inputTokens?: number;
}

/** The knowledge injection mode of a harness run. */
export type HarnessKnowledgeMode = 'on' | 'digest-only' | 'off';

/** Per-run record of the knowledge system (`knowledge-info.ts`). All numbers are 0 / empty when the mode is `off`. */
export interface KnowledgeRunInfo {
	mode: HarnessKnowledgeMode;
	/** A knowledge session was open (a service was available and the mode was not `off`). */
	active: boolean;
	/** Rule ids the ledger recorded as shown to the model (digest, glob attach, per-turn block, best_practices), in order. */
	shownRuleIds: string[];
	/** How each shown rule reached the model: `digest`, `attach`, `turn` or `tool`. */
	shownVia: Record<string, string>;
	/** Rule ids of the detector lines (`Knowledge check: file:line [ID] ...`) the model was shown after an edit. */
	detectorRuleIds: string[];
	/** Detector findings reported to the model. */
	detectorFindings: number;
	/** The finish checklist was put in front of the model. */
	checklistShown: boolean;
	/** Rule ids named in that checklist. */
	checklistRuleIds: string[];
	/** Glob attaches appended to tool results. */
	attaches: number;
	/** Per-turn "Rules that apply to this task" blocks injected. */
	turnBlocks: number;
	/** Approximate tokens (`ceil(chars / 4)`, as the knowledge budgets count) of each injected part. */
	protocolTokens: number;
	digestTokens: number;
	turnTokens: number;
	/** Tokens of attach blocks, detector lines and the finish checklist found in tool results. */
	toolTokens: number;
	/** protocol + digest + turn + tool tokens. */
	injectedTokens: number;
}

export interface HarnessScorecard {
	generatedAt: string;
	driver: 'script' | 'live' | 'mixed';
	total: number;
	passed: number;
	passRate: number;
	multiFileRate: number;
	refuseRate: number;
	testPassRate: number;
	/** How many runs carried each failure label. */
	failureCounts: Partial<Record<FailureLabel, number>>;
	/** Verification stop nudges summed over all runs, so the harness shows the same loop the editor runs. */
	verifyNudges?: number;
	/** Compile success: passed / (passed + failed) over `buildPasses` judges, skipped excluded. Null when none ran. */
	compileSuccess?: number | null;
	compileCounts?: { passed: number; failed: number; skipped: number };
	/** Mean `contextPrecision` over the tasks that have a value. Absent when no task does. */
	contextPrecision?: number;
	/** Mean `contextRecall` over the tasks that have a value. Absent when no task does. */
	contextRecall?: number;
	/** Knowledge columns (mode, rules shown, detector findings, checklist, tokens). Absent when no run had a `knowledge` option. */
	knowledge?: KnowledgeScoreSummary;
	tasks: TaskRunResult[];
}

/** Totals over the runs that carry `knowledge`. */
export interface KnowledgeScoreSummary {
	/** Modes seen, in order of first appearance. */
	modes: HarnessKnowledgeMode[];
	runs: number;
	rulesShown: number;
	detectorFindings: number;
	checklistShown: number;
	injectedTokens: number;
}

/** Knowledge option of a harness run. */
export interface HarnessKnowledgeOptions {
	mode: HarnessKnowledgeMode;
	/**
	 * The service to use. Default for `on` and `digest-only`: the local service (`getKnowledgeService()`, the bundled
	 * pack, no backend). Tests pass a fake.
	 */
	service?: import('../knowledge/api.ts').KnowledgeService;
	/**
	 * Directory the task's seed files are written to on disk and used as the workspace root. The stack detector reads the
	 * disk, so without this a harness run (in-memory files) would detect no stack. Default for a run that has `knowledge`:
	 * a fresh temp directory that is removed afterwards. Give the same directory to both arms of an A/B so the system
	 * prompts differ only by the knowledge text.
	 */
	workspaceDir?: string;
}

export interface HarnessRunOptions {
	tasks: HarnessTask[];
	/** Override model (live). Default uses each task's script. */
	model?: AgentModel;
	workspaceRoot?: string;
	/** Runs the build command of a `buildPasses` judge. Default: the task's fake result when scripted, a temp-dir copy when live. */
	buildRunner?: import('./build-judge.ts').BuildRunner;
	/**
	 * Knowledge injection for every task. Absent: nothing changes (no service is registered in the harness, so the run is
	 * exactly what it was before the knowledge system existed). `off` records zeros and opens no session.
	 */
	knowledge?: HarnessKnowledgeOptions;
}
