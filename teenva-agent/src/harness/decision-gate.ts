import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isEditToolName, isReadToolName } from '../code-index/context-usage.ts';
import { CHECK_TOOL_NAMES, canonicalToolName, isCheckCommand } from '../verification.ts';
import { liveHarnessConfig, liveHarnessModel } from './live.ts';
import { loadHarnessTasks } from './loader.ts';
import { runHarness } from './runner.ts';
import { formatScorePercent } from './score.ts';
import { writeHarnessReports } from './write-report.ts';
import type { FailureLabel, HarnessScorecard, ToolStep } from './types.ts';
import { teenvaHome } from '../workspace-state.ts';

/**
 * P0-C.7.F2: after verify/nudge fixes, decide whether remaining live failures need a stronger
 * model (or fine-tuning data). Explicit thresholds; export successful read/edit/verify/finish traces.
 */

export interface DecisionGateThresholds {
	/** Live pass rate below this (default 0.8) means the gate fires. */
	minPassRate: number;
	/** When these labels dominate and pass is still low, prefer fixing the agent loop first. */
	loopLabels: readonly FailureLabel[];
	/** When these remain after loop labels are low, recommend a stronger model. */
	modelLabels: readonly FailureLabel[];
	/** Max share of failed runs that may still carry loop labels before we call it a model problem. */
	maxLoopShareAmongFailures: number;
}

export const DEFAULT_DECISION_GATE: DecisionGateThresholds = {
	minPassRate: 0.8,
	loopLabels: ['no_verification', 'false_done'],
	modelLabels: ['bad_edit', 'wrong_file', 'stuck', 'other'],
	maxLoopShareAmongFailures: 0.25,
};

export type TraceKind = 'read' | 'edit' | 'verify' | 'finish' | 'other';

export interface DecisionGateVerdict {
	ok: boolean;
	passRate: number;
	minPassRate: number;
	failureCounts: Partial<Record<FailureLabel, number>>;
	failedRuns: number;
	loopFailures: number;
	modelFailures: number;
	/** Pass rate is below the threshold. */
	belowThreshold: boolean;
	/** Loop-style failures still dominate → fix agent first. */
	fixAgentFirst: boolean;
	/** Recommend trying a stronger candidate model on the same tasks. */
	recommendStrongerModel: boolean;
	/** Successful runs are ready to export as fine-tuning traces. */
	exportTraces: boolean;
	reasons: string[];
}

export interface TraceExportLine {
	taskId: string;
	passed: true;
	kind: TraceKind;
	tool: string;
	success: boolean;
	input: unknown;
	outputPreview: string;
}

export function classifyToolStep(step: ToolStep): TraceKind {
	const name = canonicalToolName(step.name);
	if (name === 'finish' || name === 'task_complete' || /task_?complete/i.test(step.name)) {
		return 'finish';
	}
	if (isReadToolName(step.name)) {
		return 'read';
	}
	if (isEditToolName(step.name)) {
		return 'edit';
	}
	// Terminal is in CHECK_TOOL_NAMES so the nudge can run, but for traces only test/build/lint counts as verify.
	if (isVerifyCheck(step, name)) {
		return 'verify';
	}
	return 'other';
}

function isTerminalTool(name: string): boolean {
	return /run_?(?:in_?)?terminal|shell|bash/i.test(name);
}

function isVerifyCheck(step: ToolStep, name: string): boolean {
	if (isTerminalTool(step.name) || isTerminalTool(name)) {
		const command = typeof (step.input as { command?: unknown } | undefined)?.command === 'string'
			? (step.input as { command: string }).command
			: '';
		return Boolean(command) && isCheckCommand(command);
	}
	return CHECK_TOOL_NAMES.has(name);
}

/** Score a live (or mixed) scorecard against the decision-gate thresholds. */
export function evaluateDecisionGate(
	scorecard: HarnessScorecard,
	thresholds: DecisionGateThresholds = DEFAULT_DECISION_GATE,
): DecisionGateVerdict {
	const failureCounts = scorecard.failureCounts ?? {};
	const failedRuns = Math.max(0, scorecard.total - scorecard.passed);
	const loopFailures = sumLabels(failureCounts, thresholds.loopLabels);
	const modelFailures = sumLabels(failureCounts, thresholds.modelLabels);
	const belowThreshold = scorecard.passRate < thresholds.minPassRate;
	const loopShare = failedRuns === 0 ? 0 : loopFailures / failedRuns;
	const fixAgentFirst = belowThreshold && loopShare > thresholds.maxLoopShareAmongFailures;
	const recommendStrongerModel = belowThreshold && !fixAgentFirst && (modelFailures > 0 || failedRuns > 0);
	const exportTraces = scorecard.passed > 0;
	const reasons: string[] = [];
	if (!belowThreshold) {
		reasons.push(
			`pass rate ${formatScorePercent(scorecard.passRate)} meets the ${formatScorePercent(thresholds.minPassRate)} gate; no stronger-model trigger`,
		);
	} else {
		reasons.push(
			`pass rate ${formatScorePercent(scorecard.passRate)} is below ${formatScorePercent(thresholds.minPassRate)}`,
		);
		if (fixAgentFirst) {
			reasons.push(
				`loop labels (${thresholds.loopLabels.join(', ')}) still cover ${formatScorePercent(loopShare)} of failed runs; fix the agent verify/finish loop first`,
			);
		} else if (recommendStrongerModel) {
			reasons.push(
				`loop labels are low; remaining failures look model-side (${thresholds.modelLabels.join(', ')} counts: ${modelFailures}). Try a stronger candidate model, then fine-tune on exported traces if needed`,
			);
		}
	}
	if (exportTraces) {
		reasons.push(`${scorecard.passed} successful run(s) available for read/edit/verify/finish JSONL export`);
	}
	return {
		ok: !belowThreshold,
		passRate: scorecard.passRate,
		minPassRate: thresholds.minPassRate,
		failureCounts,
		failedRuns,
		loopFailures,
		modelFailures,
		belowThreshold,
		fixAgentFirst,
		recommendStrongerModel,
		exportTraces,
		reasons,
	};
}

function sumLabels(counts: Partial<Record<FailureLabel, number>>, labels: readonly FailureLabel[]): number {
	return labels.reduce((sum, label) => sum + (counts[label] ?? 0), 0);
}

/** One JSONL line per successful read / edit / verify / finish step from passing tasks. */
export function exportSuccessfulTraces(scorecard: HarnessScorecard): TraceExportLine[] {
	const lines: TraceExportLine[] = [];
	for (const task of scorecard.tasks) {
		if (!task.passed) {
			continue;
		}
		for (const step of task.toolSequence) {
			const kind = classifyToolStep(step);
			if (kind === 'other') {
				continue;
			}
			lines.push({
				taskId: task.task.id,
				passed: true,
				kind,
				tool: step.name,
				success: step.success,
				input: step.input,
				outputPreview: step.output.slice(0, 500),
			});
		}
	}
	return lines;
}

export function tracesToJsonl(lines: readonly TraceExportLine[]): string {
	return lines.map(line => JSON.stringify(line)).join('\n') + (lines.length ? '\n' : '');
}

export async function loadScorecard(file: string): Promise<HarnessScorecard> {
	const raw = JSON.parse(await readFile(file, 'utf8')) as HarnessScorecard;
	if (typeof raw.passRate !== 'number' || !Array.isArray(raw.tasks)) {
		throw new Error(`Not a harness scorecard: ${file}`);
	}
	return raw;
}

export async function writeDecisionGateArtifacts(
	scorecard: HarnessScorecard,
	outDir: string,
	thresholds: DecisionGateThresholds = DEFAULT_DECISION_GATE,
): Promise<{ verdictPath: string; tracesPath: string; verdict: DecisionGateVerdict; traceCount: number }> {
	await mkdir(outDir, { recursive: true });
	const verdict = evaluateDecisionGate(scorecard, thresholds);
	const traces = exportSuccessfulTraces(scorecard);
	const verdictPath = path.join(outDir, 'decision-gate.json');
	const tracesPath = path.join(outDir, 'successful-traces.jsonl');
	await writeFile(verdictPath, `${JSON.stringify({ ...verdict, generatedAt: scorecard.generatedAt, driver: scorecard.driver }, null, 2)}\n`, 'utf8');
	await writeFile(tracesPath, tracesToJsonl(traces), 'utf8');
	return { verdictPath, tracesPath, verdict, traceCount: traces.length };
}

/** CLI: evaluate an existing scorecard, or run live harness then gate. */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
	const outIndex = argv.indexOf('--out');
	const outDir = path.resolve(outIndex >= 0 && argv[outIndex + 1] ? argv[outIndex + 1] : path.join(teenvaHome(), 'decision-gate'));
	const scoreIndex = argv.indexOf('--scorecard');
	const scorePath = scoreIndex >= 0 && argv[scoreIndex + 1] ? path.resolve(argv[scoreIndex + 1]) : undefined;
	const minPassIndex = argv.indexOf('--min-pass');
	const minPassRate = minPassIndex >= 0 && argv[minPassIndex + 1]
		? Number(argv[minPassIndex + 1])
		: DEFAULT_DECISION_GATE.minPassRate;
	if (!Number.isFinite(minPassRate) || minPassRate < 0 || minPassRate > 1) {
		process.stderr.write(`--min-pass must be a number between 0 and 1 (got ${argv[minPassIndex + 1]})\n`);
		return 1;
	}
	const thresholds: DecisionGateThresholds = { ...DEFAULT_DECISION_GATE, minPassRate };

	let scorecard: HarnessScorecard;
	if (scorePath) {
		scorecard = await loadScorecard(scorePath);
	} else {
		const live = liveHarnessConfig();
		if (!live) {
			process.stderr.write(
				'Set TEENVA_HARNESS_LIVE=1 with TEENVA_HARNESS_URL/KEY, or pass --scorecard path/to/scorecard.json\n',
			);
			return 1;
		}
		const tasksDir = argv.includes('--tasks-only')
			? path.resolve(argv[argv.indexOf('--tasks') + 1] ?? 'harness-live')
			: path.resolve('harness-live');
		const dirIndex = argv.indexOf('--tasks');
		const fixtureDir = dirIndex >= 0 && argv[dirIndex + 1] ? path.resolve(argv[dirIndex + 1]) : tasksDir;
		const tasks = await loadHarnessTasks(fixtureDir);
		scorecard = await runHarness({ tasks, model: liveHarnessModel(live) });
		await writeHarnessReports(scorecard, path.join(outDir, 'harness'));
	}

	const written = await writeDecisionGateArtifacts(scorecard, outDir, thresholds);
	process.stdout.write(
		`Decision gate: pass ${scorecard.passed}/${scorecard.total} (${formatScorePercent(scorecard.passRate)}); `
		+ `threshold ${formatScorePercent(thresholds.minPassRate)}; `
		+ `stronger model: ${written.verdict.recommendStrongerModel ? 'yes' : 'no'}; `
		+ `fix agent first: ${written.verdict.fixAgentFirst ? 'yes' : 'no'}\n`
		+ `Reasons:\n${written.verdict.reasons.map(line => `  - ${line}`).join('\n')}\n`
		+ `Wrote ${written.verdictPath}\nWrote ${written.tracesPath} (${written.traceCount} steps)\n`,
	);
	// Exit 0 when the gate is satisfied or when we successfully produced a model recommendation + traces.
	return written.verdict.ok || written.verdict.recommendStrongerModel ? 0 : 2;
}

function startedDirectly(): boolean {
	const entry = process.argv[1];
	return Boolean(entry && /(?:^|[\\/])decision-gate\.(?:[cm]?ts|js)$/.test(path.resolve(entry)));
}

if (startedDirectly()) {
	main().then(code => process.exit(code), error => {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(1);
	});
}
