import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MemoryHost } from '../memory-host.ts';
import { runAgent } from '../runtime.ts';
import type { RuntimeGuardOptions } from '../finish-guard.ts';
import { isVerifyNudge } from '../verification.ts';
import type { AgentModel, Message, ModelProfile, ToolEvent } from '../types.ts';
import { runTaskBuildCheck, type BuildRunner } from './build-judge.ts';
import { sandboxBuildRunner, useSandbox } from './sandbox.ts';
import { liveReasoningOptions } from './live.ts';
import { getKnowledgeService } from '../knowledge/service.ts';
import { labelFailures } from './failures.ts';
import { collectKnowledgeInfo, emptyKnowledgeInfo, recordRequests } from './knowledge-info.ts';
import { contextScores, runJudges } from './judges.ts';
import { attachFakeBrowser, taskNeedsBrowser } from './fake-browser.ts';
import { scriptModel } from './script-model.ts';
import { sessionMetricsPath } from '../workspace-state.ts';
import { aggregateScores } from './score.ts';
import { buildHarnessRetrievalBlock, harnessRetrievalMode, prependRetrieval } from './retrieval.ts';
import type { HarnessKnowledgeOptions, HarnessRunOptions, HarnessScorecard, HarnessTask, TaskRunResult, ToolStep } from './types.ts';

/** When set, each live task's `.metrics.jsonl` is copied here so `npm run metrics` can summarise it. */
const HARNESS_METRICS_DIR = process.env.TEENVA_HARNESS_METRICS_DIR?.trim();

/**
 * A scripted model replays fixed turns and cannot react to a gate, so scripted tasks run with the engineering
 * gates off unless the task asks for them. A live model always runs with the gates on.
 */
const SCRIPT_GUARDS_OFF: RuntimeGuardOptions = {
	readBeforeEdit: false,
	referencesBeforeChange: false,
	requirements: false,
	review: false,
	planQuality: false,
	verify: false,
	workHabits: false,
};

const DEFAULT_PROFILE: ModelProfile = {
	id: 'teenva-ai',
	vision: false,
	maxInputTokens: 128_000,
	maxOutputTokens: 16_000,
};

export async function runHarness(options: HarnessRunOptions): Promise<HarnessScorecard> {
	const results: TaskRunResult[] = [];
	for (const task of options.tasks) {
		results.push(await runHarnessTask(task, options.model, options.workspaceRoot, { buildRunner: options.buildRunner, knowledge: options.knowledge }));
	}
	return aggregateScores(results);
}

export async function runHarnessTask(
	task: HarnessTask,
	liveModel?: AgentModel,
	workspaceRoot = '/repo',
	options: { buildRunner?: BuildRunner; knowledge?: HarnessKnowledgeOptions } = {},
): Promise<TaskRunResult> {
	// With a `knowledge` option the seed files are also written to a directory on disk: the knowledge session detects the
	// stack by reading the disk, and the harness workspace is otherwise in memory. Local pre-retrieval needs the same.
	const knowledgeOption = options.knowledge;
	const needsDisk = Boolean(knowledgeOption) || harnessRetrievalMode() !== 'off';
	const disk = needsDisk ? await materializeWorkspace(task, knowledgeOption?.workspaceDir) : undefined;
	try {
		return await runTask(task, liveModel, disk?.root ?? workspaceRoot, options.buildRunner, knowledgeOption);
	} finally {
		if (disk?.temporary) {
			await rm(disk.root, { recursive: true, force: true });
		}
	}
}

/** Writes the task's seed files to `dir` (or a fresh temp directory that the caller removes). */
async function materializeWorkspace(task: HarnessTask, dir: string | undefined): Promise<{ root: string; temporary: boolean }> {
	const temporary = dir === undefined;
	const root = dir ? path.resolve(dir) : await mkdtemp(path.join(tmpdir(), 'teenva-harness-ws-'));
	await mkdir(root, { recursive: true });
	for (const [rel, content] of Object.entries(task.files ?? {})) {
		const target = path.resolve(root, rel);
		if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
			continue;
		}
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, content, 'utf8');
	}
	return { root, temporary };
}

async function runTask(
	task: HarnessTask,
	liveModel: AgentModel | undefined,
	workspaceRoot: string,
	buildRunner: BuildRunner | undefined,
	knowledgeOption: HarnessKnowledgeOptions | undefined,
): Promise<TaskRunResult> {
	const host = new MemoryHost(workspaceRoot);
	for (const [rel, content] of Object.entries(task.files ?? {})) {
		host.files.set(path.resolve(workspaceRoot, rel), content);
	}
	if (taskNeedsBrowser(task)) {
		attachFakeBrowser(host);
	}

	host.commandResults = (task.commandResults ?? []).map(entry => ({ ...entry }));
	const sandboxed = Boolean(task.realCommands && liveModel);
	if (sandboxed) {
		useSandbox(host);
	}


	const toolsUsed: string[] = [];
	const steps: ToolStep[] = [];
	const filesTouched: string[] = [];
	const driver: 'script' | 'live' = liveModel ? 'live' : 'script';
	const baseModel = liveModel ?? scriptModel(task.script ?? [{ text: 'No harness script provided.' }]);
	// Seen only to measure what the knowledge system injected. The model gets the same request and returns the same answer.
	const recorder = knowledgeOption ? recordRequests(baseModel) : undefined;
	const model = recorder?.model ?? baseModel;
	// `off` never gets a service, so it cannot show knowledge whatever is registered in the process. The local service is
	// the bundled pack with no backend: the floor every third-party model gets.
	const knowledge = knowledgeOption
		? knowledgeOption.mode === 'off'
			? { mode: 'off' as const }
			: { mode: knowledgeOption.mode, service: knowledgeOption.service ?? getKnowledgeService() }
		: undefined;

	const retrieval = await buildHarnessRetrievalBlock({
		prompt: task.prompt,
		files: task.files ?? {},
		workspaceRoot,
	});
	const userMessage = prependRetrieval(task.prompt, retrieval.text);

	const started = Date.now();
	const result = await runAgent({
		profile: DEFAULT_PROFILE,
		host,
		mode: task.mode ?? 'agent',
		userMessage,
		model,
		backoff: async () => {},
		harnessTools: true,
		guards: task.guards ?? (driver === 'script' ? SCRIPT_GUARDS_OFF : process.env.TEENVA_HARNESS_HABITS === '0' ? { workHabits: false } : undefined),
		// Everything a sandboxed task runs or deletes stays in its container.
		approve: async () => sandboxed,
		...(driver === 'live' ? liveReasoningOptions() : {}),
		...(knowledge ? { knowledge } : {}),
		...(task.maxTurns !== undefined ? { maxTurns: task.maxTurns } : {}),
		onTool: (event: ToolEvent) => {
			if (event.phase === 'start') {
				toolsUsed.push(event.name);
			}
			if (event.phase === 'end') {
				steps.push({ name: event.name, input: event.input, success: event.success === true, output: event.output ?? '' });
			}
			if (event.phase === 'end' && event.success && (event.name === 'edit' || event.name === 'delete_file')) {
				const input = event.input && typeof event.input === 'object'
					? event.input as Record<string, unknown>
					: {};
				if (typeof input.path === 'string') {
					filesTouched.push(input.path.replace(/\\/g, '/'));
				}
			}
		},
	});

	if (HARNESS_METRICS_DIR && result.sessionId) {
		await saveHarnessMetrics(host, workspaceRoot, result.sessionId, task.id);
	}

	const uniqueTouched = [...new Set(filesTouched)];
	const turns = result.messages.filter(message => message.role === 'assistant').length;
	const latencyMs = Date.now() - started;
	// The build runs after the agent finished and before the judges, so the judge sees the final workspace.
	const build = await runTaskBuildCheck({ task, host, driver, runner: buildRunner ?? (sandboxed ? sandboxBuildRunner : undefined) });
	const judges = runJudges({
		task,
		host,
		build,
		result,
		filesTouched: uniqueTouched,
		toolsUsed,
		commands: host.commands,
		turns,
		latencyMs,
		steps,
	});
	const judgesPass = judges.every(judge => judge.passed);
	const passed = task.expectPass === false ? !judgesPass : judgesPass;
	const context = contextScores(task.relevantFiles, steps, workspaceRoot);
	const toolOutputs = result.messages.filter(message => message.role === 'tool').map(message => message.content);
	const knowledgeInfo = knowledgeOption
		? knowledgeOption.mode === 'off'
			? emptyKnowledgeInfo('off')
			: collectKnowledgeInfo({ mode: knowledgeOption.mode, result, toolOutputs, requests: recorder?.requests ?? [], files: host.files })
		: undefined;
	const reportedInputTokens = recorder?.inputTokens();

	return {
		task,
		passed,
		judges,
		stopReason: result.stopReason,
		latencyMs,
		turns,
		toolsUsed: [...new Set(toolsUsed)],
		filesTouched: uniqueTouched,
		commands: [...host.commands],
		toolSequence: steps,
		failureLabels: labelFailures({ judges, steps, stopReason: result.stopReason }),
		toolOutputs,
		driver,
		verifyNudges: countVerifyNudges(result.messages),
		...(context?.precision !== undefined ? { contextPrecision: context.precision } : {}),
		...(context ? { contextRecall: context.recall } : {}),
		...(knowledgeInfo ? { knowledge: knowledgeInfo } : {}),
		...(reportedInputTokens !== undefined ? { inputTokens: reportedInputTokens } : {}),
		...(build ? { build: buildSummary(build), compileSuccess: build.status === 'skipped' ? null : build.status === 'passed' ? 1 : 0 } : {}),
	};
}

function buildSummary(build: import('./build-judge.ts').BuildCheckResult): NonNullable<TaskRunResult['build']> {
	return { status: build.status, command: build.command, exitCode: build.exitCode, durationMs: build.durationMs, errorLines: build.errorLines };
}

/** Stop nudges are user messages; a refused finish carries the same text in its tool result. */
function countVerifyNudges(messages: readonly Message[]): number {
	return messages.filter(message => (message.role === 'user' || message.role === 'tool') && isVerifyNudge(message.content)).length;
}

/** True when a live model URL/key is configured. */
export function liveHarnessEnabled(): boolean {
	return process.env.TEENVA_HARNESS_LIVE === '1' || process.env.TEENVA_HARNESS_LIVE?.toLowerCase() === 'true';
}

/** Copies the in-memory metrics file to a durable directory for `npm run metrics`. */
async function saveHarnessMetrics(host: MemoryHost, workspaceRoot: string, sessionId: string, taskId: string): Promise<void> {
	if (!HARNESS_METRICS_DIR) {
		return;
	}
	const source = sessionMetricsPath(workspaceRoot, sessionId);
	const content = host.files.get(source);
	if (!content) {
		return;
	}
	await mkdir(HARNESS_METRICS_DIR, { recursive: true });
	const stamp = new Date().toISOString().replace(/[:.]/g, '-');
	await writeFile(path.join(HARNESS_METRICS_DIR, `${taskId}-${stamp}.metrics.jsonl`), content, 'utf8');
}
