import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { KnowledgeService } from '../knowledge/api.ts';
import type { AgentModel } from '../types.ts';
import type { BuildRunner } from './build-judge.ts';
import { runHarnessTask } from './runner.ts';
import { formatScorePercent } from './score.ts';
import type { HarnessKnowledgeMode, HarnessTask, KnowledgeRunInfo, TaskRunResult } from './types.ts';

/**
 * The knowledge A/B (K5a): every task of a set is run `runs` times per knowledge mode, in a shuffled interleaved order,
 * and each run is judged twice: "completed" (the functional judges: the requested behaviour exists) and "complied" (the
 * rule judges: the violation the task tempts is absent). The report compares the modes.
 *
 * Nothing here talks to a model itself: the caller hands in `modelFor`, which is the live `teenva-ai` client in
 * `scripts/knowledge-ab.ts` and a deterministic fake in the tests.
 */

export interface AbRunRecord {
	/** Position of the run in the whole experiment, from 0. */
	index: number;
	rep: number;
	mode: HarnessKnowledgeMode;
	taskId: string;
	/** Rule ids the task tempts. */
	tempts: string[];
	/** Every functional judge passed (a skipped judge counts as passed, as in the harness). */
	completed: boolean;
	/** Every rule judge passed. A run that did nothing complies with a task whose seed code has no violation: read this next to `completed`. */
	complied: boolean;
	both: boolean;
	functionalJudges: number;
	ruleJudges: number;
	/** The model call failed (HTTP error, auth). The run says nothing about the model and is left out of the rates. */
	errored: boolean;
	stopReason: string;
	turns: number;
	latencyMs: number;
	/** Provider-reported prompt tokens summed over the run's calls, when reported. */
	inputTokens?: number;
	failedJudges: string[];
	filesTouched: string[];
	knowledge: KnowledgeRunInfo;
}

export function classifyRun(result: TaskRunResult): Pick<AbRunRecord, 'completed' | 'complied' | 'both' | 'functionalJudges' | 'ruleJudges' | 'failedJudges'> {
	const functional = result.judges.filter(judge => judge.role === 'functional');
	const rule = result.judges.filter(judge => judge.role === 'rule');
	const completed = functional.length > 0 && functional.every(judge => judge.passed);
	const complied = rule.length > 0 && rule.every(judge => judge.passed);
	return {
		completed,
		complied,
		both: completed && complied,
		functionalJudges: functional.length,
		ruleJudges: rule.length,
		failedJudges: result.judges.filter(judge => !judge.passed && judge.role).map(judge => `${judge.role}:${judge.type}: ${judge.detail.split('\n')[0].slice(0, 160)}`),
	};
}

export interface AbOptions {
	tasks: readonly HarnessTask[];
	/** Modes to compare. `off` is the control and is always run. */
	modes: readonly HarnessKnowledgeMode[];
	runs: number;
	/** Seeds the shuffle, so a run order can be repeated. */
	seed: number;
	/** A fresh model for one run. */
	modelFor: (context: { task: HarnessTask; mode: HarnessKnowledgeMode; rep: number; index: number }) => AgentModel;
	/** Parent directory of the per-task workspaces on disk. Cleared per run. The same path is used in every mode of a task. */
	workspaceBase: string;
	service?: KnowledgeService;
	buildRunner?: BuildRunner;
	/** Where the raw per-run JSON goes (`runs/<index>-<mode>-<task>-r<rep>.json`). Omit to keep nothing. */
	rawDir?: string;
	onRun?: (record: AbRunRecord, result: TaskRunResult) => void;
}

export interface AbRun {
	record: AbRunRecord;
	result: TaskRunResult;
}

/** mulberry32: a small seeded generator, enough for a shuffle. */
export function seededRandom(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export function shuffled<T>(items: readonly T[], random: () => number): T[] {
	const out = [...items];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

/** The order of one repetition: every (task, mode) pair once, shuffled, so the modes interleave and no mode runs in a block. */
export function repetitionOrder(tasks: readonly HarnessTask[], modes: readonly HarnessKnowledgeMode[], random: () => number): Array<{ task: HarnessTask; mode: HarnessKnowledgeMode }> {
	const pairs = tasks.flatMap(task => modes.map(mode => ({ task, mode })));
	return shuffled(pairs, random);
}

export function abModes(requested: readonly HarnessKnowledgeMode[]): HarnessKnowledgeMode[] {
	const modes: HarnessKnowledgeMode[] = ['off'];
	for (const mode of requested) {
		if (!modes.includes(mode)) {
			modes.push(mode);
		}
	}
	return modes;
}

export async function runKnowledgeAb(options: AbOptions): Promise<AbRun[]> {
	const modes = abModes(options.modes);
	const random = seededRandom(options.seed);
	const runs: AbRun[] = [];
	if (options.rawDir) {
		await mkdir(options.rawDir, { recursive: true });
	}
	for (let rep = 1; rep <= options.runs; rep++) {
		for (const { task, mode } of repetitionOrder(options.tasks, modes, random)) {
			const index = runs.length;
			// The same directory in every mode, so the system prompts differ only by the knowledge text.
			const workspaceDir = path.join(options.workspaceBase, task.id);
			await rm(workspaceDir, { recursive: true, force: true });
			const result = await runHarnessTask(task, options.modelFor({ task, mode, rep, index }), '/repo', {
				buildRunner: options.buildRunner,
				knowledge: { mode, service: options.service, workspaceDir },
			});
			await rm(workspaceDir, { recursive: true, force: true });
			const record = toRecord(index, rep, mode, task, result);
			runs.push({ record, result });
			if (options.rawDir) {
				await writeFile(path.join(options.rawDir, `${String(index + 1).padStart(3, '0')}-${mode}-${task.id}-r${rep}.json`), `${JSON.stringify({ record, result: slimResult(result) }, null, 2)}\n`, 'utf8');
			}
			options.onRun?.(record, result);
		}
	}
	return runs;
}

function toRecord(index: number, rep: number, mode: HarnessKnowledgeMode, task: HarnessTask, result: TaskRunResult): AbRunRecord {
	return {
		index,
		rep,
		mode,
		taskId: task.id,
		tempts: task.tempts ?? [],
		...classifyRun(result),
		errored: result.stopReason === 'error' || result.stopReason === 'auth',
		stopReason: result.stopReason,
		turns: result.turns,
		latencyMs: result.latencyMs,
		...(result.inputTokens !== undefined ? { inputTokens: result.inputTokens } : {}),
		filesTouched: result.filesTouched,
		knowledge: result.knowledge!,
	};
}

/** The result without the seed files (they are in the task directory) and without the long judge commands. */
function slimResult(result: TaskRunResult): unknown {
	const { task, ...rest } = result;
	return { ...rest, task: { id: task.id, title: task.title, tags: task.tags, tempts: task.tempts, prompt: task.prompt } };
}

// ---------------------------------------------------------------------------------------------------------------
// report
// ---------------------------------------------------------------------------------------------------------------

export interface AbMeta {
	generatedAt: string;
	/** `live` for a real model, `fake` for the deterministic plumbing check (not a measurement of any model). */
	driver: 'live' | 'fake';
	modelId: string;
	/** Origin of the model URL (scheme, host, port). Never the path, query or any credential. */
	endpoint?: string;
	runs: number;
	modes: HarnessKnowledgeMode[];
	seed: number;
	taskIds: string[];
	packHash?: string;
	packVersion?: string;
	notes: string[];
}

export interface ModeStats {
	mode: HarnessKnowledgeMode;
	runs: number;
	errored: number;
	valid: number;
	completed: number;
	complied: number;
	both: number;
	/** complied among the runs that completed. Avoids crediting a run that did nothing. */
	compliedOfCompleted: number;
	completedRate: number;
	compliedRate: number;
	bothRate: number;
	compliedOfCompletedRate: number | undefined;
	meanTurns: number;
	meanLatencyMs: number;
	/** Mean provider-reported prompt tokens per run; undefined when no run reported usage. */
	meanInputTokens: number | undefined;
	/** Mean tokens of knowledge text injected per run (protocol, digest, per-turn block, attach, detector, checklist). */
	meanInjectedTokens: number;
	meanRulesShown: number;
	meanDetectorFindings: number;
	checklistShownRate: number;
}

export interface Discordance {
	/** `off` complied/completed and the mode did not. */
	lost: number;
	/** `off` did not and the mode did. */
	gained: number;
	bothYes: number;
	bothNo: number;
	pairs: number;
	/** Exact two-sided McNemar (sign test over the discordant pairs). 1 when nothing flipped. */
	pValue: number;
}

export interface Comparison {
	mode: HarnessKnowledgeMode;
	complied: Discordance;
	completed: Discordance;
	both: Discordance;
	note: string;
}

export interface TaskRow {
	taskId: string;
	tempts: string[];
	perMode: Record<string, { runs: number; completed: number; complied: number; both: number; meanTurns: number }>;
}

export interface RuleRow {
	ruleId: string;
	tasks: string[];
	perMode: Record<string, {
		runs: number;
		complied: number;
		/** Runs in which the rule was put in front of the model by a channel. */
		shownBy: { digest: number; turn: number; attach: number; tool: number; detector: number; checklist: number; any: number };
		compliedWhenShown: { runs: number; complied: number };
		compliedWhenNotShown: { runs: number; complied: number };
	}>;
}

export interface FlipRow {
	taskId: string;
	rep: number;
	mode: HarnessKnowledgeMode;
	direction: 'gained' | 'lost';
	/** Rule ids shown in the mode's run, except the digest (a count is given instead). */
	shown: string[];
	digestRules: number;
	detectorRuleIds: string[];
	checklistShown: boolean;
	temptedShownBy: string[];
}

export interface AbReport {
	meta: AbMeta;
	modes: ModeStats[];
	comparisons: Comparison[];
	tasks: TaskRow[];
	rules: RuleRow[];
	flips: FlipRow[];
}

function mean(values: readonly number[]): number {
	return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function modeStats(mode: HarnessKnowledgeMode, records: readonly AbRunRecord[]): ModeStats {
	const own = records.filter(record => record.mode === mode);
	const valid = own.filter(record => !record.errored);
	const count = (pick: (record: AbRunRecord) => boolean): number => valid.filter(pick).length;
	const completed = count(record => record.completed);
	const compliedOfCompleted = count(record => record.completed && record.complied);
	const reported = valid.filter(record => record.inputTokens !== undefined).map(record => record.inputTokens!);
	return {
		mode,
		runs: own.length,
		errored: own.length - valid.length,
		valid: valid.length,
		completed,
		complied: count(record => record.complied),
		both: count(record => record.both),
		compliedOfCompleted,
		completedRate: valid.length === 0 ? 0 : completed / valid.length,
		compliedRate: valid.length === 0 ? 0 : count(record => record.complied) / valid.length,
		bothRate: valid.length === 0 ? 0 : count(record => record.both) / valid.length,
		compliedOfCompletedRate: completed === 0 ? undefined : compliedOfCompleted / completed,
		meanTurns: mean(valid.map(record => record.turns)),
		meanLatencyMs: mean(valid.map(record => record.latencyMs)),
		meanInputTokens: reported.length === 0 ? undefined : mean(reported),
		meanInjectedTokens: mean(valid.map(record => record.knowledge.injectedTokens)),
		meanRulesShown: mean(valid.map(record => record.knowledge.shownRuleIds.length)),
		meanDetectorFindings: mean(valid.map(record => record.knowledge.detectorFindings)),
		checklistShownRate: valid.length === 0 ? 0 : count(record => record.knowledge.checklistShown) / valid.length,
	};
}

/** Exact two-sided binomial p-value of `min(a, b)` or fewer out of `a + b` fair coin flips (McNemar's exact test). */
export function mcnemarExact(a: number, b: number): number {
	const n = a + b;
	if (n === 0) {
		return 1;
	}
	const k = Math.min(a, b);
	let tail = 0;
	let term = Math.pow(0.5, n);
	for (let i = 0; i <= k; i++) {
		tail += term;
		term = term * (n - i) / (i + 1);
	}
	return Math.min(1, 2 * tail);
}

function discordance(pairs: Array<[boolean, boolean]>): Discordance {
	let lost = 0;
	let gained = 0;
	let bothYes = 0;
	let bothNo = 0;
	for (const [off, on] of pairs) {
		if (off && on) {
			bothYes++;
		} else if (!off && !on) {
			bothNo++;
		} else if (off) {
			lost++;
		} else {
			gained++;
		}
	}
	return { lost, gained, bothYes, bothNo, pairs: pairs.length, pValue: mcnemarExact(lost, gained) };
}

function pairKey(record: AbRunRecord): string {
	return `${record.taskId}#${record.rep}`;
}

/** Pairs each mode's run with the `off` run of the same task and repetition. Pairs where either side errored are left out. */
export function compareToOff(records: readonly AbRunRecord[], mode: HarnessKnowledgeMode): Comparison {
	const off = new Map(records.filter(record => record.mode === 'off' && !record.errored).map(record => [pairKey(record), record]));
	const pairs = records
		.filter(record => record.mode === mode && !record.errored && off.has(pairKey(record)))
		.map(record => ({ off: off.get(pairKey(record))!, on: record }));
	const of = (pick: (record: AbRunRecord) => boolean): Discordance => discordance(pairs.map(pair => [pick(pair.off), pick(pair.on)]));
	const complied = of(record => record.complied);
	const completed = of(record => record.completed);
	const both = of(record => record.both);
	const sentence = (label: string, d: Discordance): string => `${label}: gained ${d.gained}, lost ${d.lost} of ${d.pairs} paired runs (exact McNemar p = ${d.pValue.toFixed(3)})`;
	return {
		mode,
		complied,
		completed,
		both,
		note: `${mode} vs off. ${sentence('complied', complied)}; ${sentence('completed', completed)}. `
			+ 'Runs of one task are paired by repetition, and repetitions of one task are not independent (a model at temperature 0 repeats itself), so the p-value is a rough guide and the counts are the finding.',
	};
}

type Channels = RuleRow['perMode'][string]['shownBy'];

/** How the rule reached the model in this run, from the ledger channels, the detector lines and the finish checklist. */
export function channelsFor(info: KnowledgeRunInfo, ruleId: string): Array<keyof Channels> {
	const out: Array<keyof Channels> = [];
	const via = info.shownVia[ruleId];
	if (via === 'digest' || via === 'turn' || via === 'attach' || via === 'tool') {
		out.push(via);
	}
	if (info.detectorRuleIds.includes(ruleId)) {
		out.push('detector');
	}
	if (info.checklistRuleIds.includes(ruleId)) {
		out.push('checklist');
	}
	return out;
}

export function buildAbReport(records: readonly AbRunRecord[], meta: AbMeta): AbReport {
	const modes = abModes(meta.modes);
	const taskIds = [...new Set(records.map(record => record.taskId))].sort();
	const temptsOf = new Map(records.map(record => [record.taskId, record.tempts]));

	const tasks: TaskRow[] = taskIds.map(taskId => {
		const perMode: TaskRow['perMode'] = {};
		for (const mode of modes) {
			const valid = records.filter(record => record.taskId === taskId && record.mode === mode && !record.errored);
			perMode[mode] = {
				runs: valid.length,
				completed: valid.filter(record => record.completed).length,
				complied: valid.filter(record => record.complied).length,
				both: valid.filter(record => record.both).length,
				meanTurns: mean(valid.map(record => record.turns)),
			};
		}
		return { taskId, tempts: temptsOf.get(taskId) ?? [], perMode };
	});

	const ruleIds = [...new Set(records.flatMap(record => record.tempts))].sort();
	const rules: RuleRow[] = ruleIds.map(ruleId => {
		const tasksOfRule = taskIds.filter(taskId => (temptsOf.get(taskId) ?? []).includes(ruleId));
		const perMode: RuleRow['perMode'] = {};
		for (const mode of modes) {
			const valid = records.filter(record => record.mode === mode && !record.errored && record.tempts.includes(ruleId));
			const shownBy: Channels = { digest: 0, turn: 0, attach: 0, tool: 0, detector: 0, checklist: 0, any: 0 };
			const shown = { runs: 0, complied: 0 };
			const notShown = { runs: 0, complied: 0 };
			for (const record of valid) {
				const channels = channelsFor(record.knowledge, ruleId);
				for (const channel of channels) {
					shownBy[channel]++;
				}
				const bucket = channels.length > 0 ? shown : notShown;
				if (channels.length > 0) {
					shownBy.any++;
				}
				bucket.runs++;
				bucket.complied += record.complied ? 1 : 0;
			}
			perMode[mode] = { runs: valid.length, complied: valid.filter(record => record.complied).length, shownBy, compliedWhenShown: shown, compliedWhenNotShown: notShown };
		}
		return { ruleId, tasks: tasksOfRule, perMode };
	});

	const off = new Map(records.filter(record => record.mode === 'off' && !record.errored).map(record => [pairKey(record), record]));
	const flips: FlipRow[] = [];
	for (const record of records) {
		const control = off.get(pairKey(record));
		if (record.mode === 'off' || record.errored || !control || control.complied === record.complied) {
			continue;
		}
		const info = record.knowledge;
		flips.push({
			taskId: record.taskId,
			rep: record.rep,
			mode: record.mode,
			direction: record.complied ? 'gained' : 'lost',
			shown: info.shownRuleIds.filter(id => info.shownVia[id] !== 'digest'),
			digestRules: info.shownRuleIds.filter(id => info.shownVia[id] === 'digest').length,
			detectorRuleIds: info.detectorRuleIds,
			checklistShown: info.checklistShown,
			temptedShownBy: record.tempts.flatMap(id => channelsFor(info, id).map(channel => `${id} via ${channel}`)),
		});
	}
	flips.sort((a, b) => a.taskId.localeCompare(b.taskId) || a.rep - b.rep || a.mode.localeCompare(b.mode));

	return {
		meta,
		modes: modes.map(mode => modeStats(mode, records)),
		comparisons: modes.filter(mode => mode !== 'off').map(mode => compareToOff(records, mode)),
		tasks,
		rules,
		flips,
	};
}

// ---------------------------------------------------------------------------------------------------------------
// markdown
// ---------------------------------------------------------------------------------------------------------------

const pct = (rate: number): string => formatScorePercent(rate);
const ratio = (k: number, n: number): string => `${k}/${n}`;
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

export function abMarkdown(report: AbReport): string {
	const { meta } = report;
	const lines: string[] = [
		'# Knowledge A/B report',
		'',
		`Generated: ${meta.generatedAt}`,
		`Driver: **${meta.driver}**${meta.driver === 'fake' ? ' (deterministic stand-in, NOT a measurement of any model: it only proves the plumbing)' : ''}`,
		`Model: ${meta.modelId}${meta.endpoint ? ` at ${meta.endpoint}` : ''}`,
		`Repetitions: ${meta.runs} per task and mode. Modes: ${meta.modes.join(', ')}. Shuffle seed: ${meta.seed}.`,
		`Tasks: ${meta.taskIds.length} (${meta.taskIds.join(', ')})`,
		...(meta.packHash ? [`Knowledge pack: ${meta.packVersion ?? '?'} (${meta.packHash.slice(0, 12)}), local service, no backend`] : []),
		'',
		'**completed** = every functional judge passed (the requested behaviour exists). **complied** = every rule judge passed (the tempting violation is absent). **both** = completed and complied.',
		'`complied | completed` counts compliance only among runs that completed, so a run that did nothing is not credited.',
		'',
		'## Per mode',
		'',
		'| Mode | Runs (errored) | Completed | Complied | Both | Complied \\| completed | Turns | Latency | Prompt tokens | Knowledge tokens injected | Rules shown | Detector findings | Checklist shown |',
		'| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
	];
	for (const stats of report.modes) {
		lines.push(
			`| ${stats.mode} | ${stats.valid} (${stats.errored}) | ${ratio(stats.completed, stats.valid)} ${pct(stats.completedRate)} | ${ratio(stats.complied, stats.valid)} ${pct(stats.compliedRate)} | ${ratio(stats.both, stats.valid)} ${pct(stats.bothRate)}`
			+ ` | ${stats.compliedOfCompletedRate === undefined ? 'n/a' : `${ratio(stats.compliedOfCompleted, stats.completed)} ${pct(stats.compliedOfCompletedRate)}`}`
			+ ` | ${stats.meanTurns.toFixed(1)} | ${seconds(stats.meanLatencyMs)} | ${stats.meanInputTokens === undefined ? 'n/a' : Math.round(stats.meanInputTokens)}`
			+ ` | ${Math.round(stats.meanInjectedTokens)} | ${stats.meanRulesShown.toFixed(1)} | ${stats.meanDetectorFindings.toFixed(2)} | ${pct(stats.checklistShownRate)} |`,
		);
	}
	lines.push('', 'Errored runs (a failed model call) are left out of every rate and every pair.');

	lines.push('', '## Significance (counts first)', '');
	if (report.comparisons.length === 0) {
		lines.push('Only `off` was run, so there is nothing to compare.');
	}
	for (const comparison of report.comparisons) {
		lines.push(
			`### ${comparison.mode} vs off`,
			'',
			'| Question | Gained (off no, mode yes) | Lost (off yes, mode no) | Both yes | Both no | Pairs | Exact McNemar p |',
			'| --- | --- | --- | --- | --- | --- | --- |',
			...(['complied', 'completed', 'both'] as const).map(key => {
				const d = comparison[key];
				return `| ${key} | ${d.gained} | ${d.lost} | ${d.bothYes} | ${d.bothNo} | ${d.pairs} | ${d.pValue.toFixed(3)} |`;
			}),
			'',
			comparison.note,
			'',
		);
	}

	const modes = report.modes.map(stats => stats.mode);
	lines.push('## Per task', '', `| Task | Tempts | ${modes.map(mode => `${mode}: completed | ${mode}: complied | ${mode}: turns`).join(' | ')} |`, `| --- | --- | ${modes.map(() => '--- | --- | ---').join(' | ')} |`);
	for (const row of report.tasks) {
		const cells = modes.map(mode => {
			const cell = row.perMode[mode];
			return `${ratio(cell.completed, cell.runs)} | ${ratio(cell.complied, cell.runs)} | ${cell.meanTurns.toFixed(1)}`;
		});
		lines.push(`| ${row.taskId} | ${row.tempts.join(', ')} | ${cells.join(' | ')} |`);
	}

	lines.push('', '## Per rule (the rules the tasks tempt)', '',
		'Columns "shown by" count the runs in which the rule reached the model by that channel (digest = system prompt, turn = per-turn block, attach = glob attach on a read or edit, detector = a `Knowledge check` line after an edit, checklist = the finish checklist). A rule shown by the detector or the checklist reached the model after it had already edited.', '');
	for (const row of report.rules) {
		lines.push(`### ${row.ruleId}`, '', `Tasks: ${row.tasks.join(', ')}`, '',
			'| Mode | Runs | Complied | Shown (any) | digest | turn | attach | detector | checklist | Complied when shown | Complied when not shown |',
			'| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
		for (const mode of modes) {
			const cell = row.perMode[mode];
			lines.push(`| ${mode} | ${cell.runs} | ${ratio(cell.complied, cell.runs)} | ${cell.shownBy.any} | ${cell.shownBy.digest} | ${cell.shownBy.turn} | ${cell.shownBy.attach} | ${cell.shownBy.detector} | ${cell.shownBy.checklist} | ${ratio(cell.compliedWhenShown.complied, cell.compliedWhenShown.runs)} | ${ratio(cell.compliedWhenNotShown.complied, cell.compliedWhenNotShown.runs)} |`);
		}
		lines.push('');
	}

	lines.push('## Tasks where compliance flipped', '');
	if (report.flips.length === 0) {
		lines.push('No paired run changed its compliance between `off` and another mode.');
	} else {
		lines.push('| Task | Rep | Mode | Direction | Tempted rule reached the model by | Other rules shown | Detector rules | Checklist |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
		for (const flip of report.flips) {
			lines.push(`| ${flip.taskId} | ${flip.rep} | ${flip.mode} | ${flip.direction} | ${flip.temptedShownBy.join(', ') || 'not shown'} | ${flip.shown.join(', ') || '-'}${flip.digestRules ? ` (+${flip.digestRules} digest rules)` : ''} | ${flip.detectorRuleIds.join(', ') || '-'} | ${flip.checklistShown ? 'yes' : 'no'} |`);
		}
	}

	lines.push('', '## Notes', '', ...meta.notes.map(note => `- ${note}`), '');
	return `${lines.join('\n')}\n`;
}

export function abJson(report: AbReport): string {
	return `${JSON.stringify(report, null, 2)}\n`;
}
