/**
 * `npm run harness:knowledge`: the live A/B of the Teenva knowledge system (K5a).
 *
 * For each repetition it runs the whole task set of `harness-live-knowledge/` once per knowledge mode (`off` and `on`, and
 * `digest-only` when asked), in a shuffled interleaved order, against the live `teenva-ai` model, and writes raw per-run JSON
 * plus a comparison report to `.teenva/harness-knowledge/<timestamp>/`.
 *
 *   TEENVA_HARNESS_LIVE=1 TEENVA_HARNESS_URL=... TEENVA_HARNESS_KEY=... TEENVA_HARNESS_MODEL=teenva-ai npm run harness:knowledge
 *
 * Env:  TEENVA_AB_RUNS (default 3), TEENVA_AB_MODES (default `off,on`; for example `off,on,digest-only`),
 *       TEENVA_AB_TASKS (comma list of task ids, default all), TEENVA_AB_SEED (shuffle seed, default 20261217),
 *       TEENVA_AB_OUT (default .teenva/harness-knowledge).
 * Flags: --runs N  --modes off,on  --tasks-dir DIR  --only id,id  --out DIR  --seed N
 *        --fake [--fake-repair]   run with the deterministic rule-aware stand-in instead of a model (plumbing check, not a measurement)
 *
 * The model must be `teenva-ai`. The key is read from the environment and is never written anywhere: the output carries the
 * model id and the origin of the URL only, and the run is refused if the key would appear in a file.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getKnowledgeService } from '../src/knowledge/service.ts';
import { teenvaHome } from '../src/workspace-state.ts';
import { normalizeInjectionMode } from '../src/knowledge/protocol.ts';
import { liveHarnessConfig, liveHarnessModel } from '../src/harness/live.ts';
import { loadHarnessTasks } from '../src/harness/loader.ts';
import { abJson, abMarkdown, abModes, buildAbReport, runKnowledgeAb, type AbMeta, type AbRunRecord } from '../src/harness/knowledge-ab.ts';
import { loadFakeSpec, ruleAwareModel } from '../src/harness/knowledge-fake.ts';
import type { AgentModel } from '../src/types.ts';
import type { HarnessKnowledgeMode, HarnessTask } from '../src/harness/types.ts';

/** The only model the A/B may run against. */
export const AB_MODEL = 'teenva-ai';
export const DEFAULT_TASKS_DIR = 'harness-live-knowledge';
export const DEFAULT_OUT_DIR = path.join(teenvaHome(), 'harness-knowledge');

export interface AbCliOptions {
	runs: number;
	modes: HarnessKnowledgeMode[];
	tasksDir: string;
	only: string[];
	out: string;
	seed: number;
	fake: boolean;
	fakeRepair: boolean;
}

export class AbUsageError extends Error {}

function flag(argv: readonly string[], name: string): string | undefined {
	const index = argv.indexOf(name);
	return index >= 0 && argv[index + 1] && !argv[index + 1].startsWith('--') ? argv[index + 1] : undefined;
}

function positiveInt(text: string | undefined, label: string, fallback: number): number {
	if (text === undefined || text.trim() === '') {
		return fallback;
	}
	const value = Number(text);
	if (!Number.isInteger(value) || value < 1) {
		throw new AbUsageError(`${label} must be a positive integer (got ${JSON.stringify(text)})`);
	}
	return value;
}

export function parseAbOptions(argv: readonly string[], env: NodeJS.ProcessEnv): AbCliOptions {
	const modeText = flag(argv, '--modes') ?? env.TEENVA_AB_MODES ?? 'off,on';
	const requested = modeText.split(',').map(part => part.trim().toLowerCase()).filter(Boolean);
	const modes: HarnessKnowledgeMode[] = [];
	for (const part of requested) {
		const mode = normalizeInjectionMode(part, 'off');
		if (mode === 'off' && part !== 'off') {
			throw new AbUsageError(`TEENVA_AB_MODES / --modes: unknown mode ${JSON.stringify(part)} (use off, on, digest-only)`);
		}
		modes.push(mode);
	}
	const only = (flag(argv, '--only') ?? env.TEENVA_AB_TASKS ?? '').split(',').map(part => part.trim()).filter(Boolean);
	return {
		runs: positiveInt(flag(argv, '--runs') ?? env.TEENVA_AB_RUNS, 'TEENVA_AB_RUNS / --runs', 3),
		modes: abModes(modes.length > 0 ? modes : ['on']),
		tasksDir: path.resolve(flag(argv, '--tasks-dir') ?? DEFAULT_TASKS_DIR),
		only,
		out: path.resolve(flag(argv, '--out') ?? env.TEENVA_AB_OUT ?? DEFAULT_OUT_DIR),
		seed: positiveInt(flag(argv, '--seed') ?? env.TEENVA_AB_SEED, 'TEENVA_AB_SEED / --seed', 20261217),
		fake: argv.includes('--fake'),
		fakeRepair: argv.includes('--fake-repair'),
	};
}

export interface AbCliDeps {
	/** Replaces the model of each run (tests). */
	modelFor?: (context: { task: HarnessTask; mode: HarnessKnowledgeMode; rep: number }) => AgentModel;
	stdout?: (text: string) => void;
	/** Parent of the per-task workspaces on disk. Default: a fresh temp directory, removed at the end. */
	workspaceBase?: string;
	now?: () => Date;
}

/** Throws when the text carries the key. Called on everything that is about to be written. */
export function assertNoSecret(text: string, key: string | undefined, label: string): void {
	if (key && key.length >= 6 && text.includes(key)) {
		throw new Error(`refusing to write ${label}: it contains the API key`);
	}
}

export interface AbCliResult {
	outDir: string;
	markdown: string;
	records: AbRunRecord[];
}

export async function runAbCli(argv: readonly string[], env: NodeJS.ProcessEnv = process.env, deps: AbCliDeps = {}): Promise<AbCliResult> {
	const options = parseAbOptions(argv, env);
	const write = deps.stdout ?? ((text: string) => { process.stdout.write(text); });
	const now = deps.now ?? (() => new Date());

	const loaded = await loadHarnessTasks(options.tasksDir);
	const tasks = options.only.length === 0 ? loaded : loaded.filter(task => options.only.includes(task.id));
	if (loaded.length === 0) {
		throw new AbUsageError(`no tasks found in ${options.tasksDir}`);
	}
	const unknown = options.only.filter(id => !loaded.some(task => task.id === id));
	if (unknown.length > 0 || tasks.length === 0) {
		throw new AbUsageError(`unknown task id(s): ${unknown.join(', ') || '(none selected)'}. Known: ${loaded.map(task => task.id).join(', ')}`);
	}

	let modelFor: NonNullable<AbCliDeps['modelFor']>;
	let driver: AbMeta['driver'];
	let modelId = AB_MODEL;
	let endpoint: string | undefined;
	let key: string | undefined;
	let temperature: string | undefined;
	if (deps.modelFor) {
		modelFor = deps.modelFor;
		driver = options.fake ? 'fake' : 'live';
	} else if (options.fake) {
		const specs = new Map<string, Awaited<ReturnType<typeof loadFakeSpec>>>();
		for (const task of tasks) {
			specs.set(task.id, await loadFakeSpec(options.tasksDir, task.id));
		}
		const missing = tasks.filter(task => !specs.get(task.id));
		if (missing.length > 0) {
			throw new AbUsageError(`--fake needs a fake.json next to task.json; missing for: ${missing.map(task => task.id).join(', ')}`);
		}
		modelFor = ({ task }) => ruleAwareModel(task, specs.get(task.id)!, { repair: options.fakeRepair });
		driver = 'fake';
		modelId = 'fake-rule-aware';
	} else {
		const requested = env.TEENVA_HARNESS_MODEL?.trim();
		if (requested && requested !== AB_MODEL) {
			throw new AbUsageError(`the knowledge A/B runs against ${AB_MODEL} only (TEENVA_HARNESS_MODEL is ${JSON.stringify(requested)})`);
		}
		const config = liveHarnessConfig(env);
		if (!config) {
			throw new AbUsageError('live model not configured. Set TEENVA_HARNESS_LIVE=1, TEENVA_HARNESS_URL and TEENVA_HARNESS_KEY (and TEENVA_HARNESS_MODEL=teenva-ai), or pass --fake for the plumbing check.');
		}
		if (config.modelId !== AB_MODEL) {
			throw new AbUsageError(`the knowledge A/B runs against ${AB_MODEL} only (got ${JSON.stringify(config.modelId)})`);
		}
		key = config.apiKey;
		modelId = config.modelId;
		endpoint = safeOrigin(config.url);
		temperature = env.TEENVA_HARNESS_TEMPERATURE?.trim() || '0 (default)';
		modelFor = () => liveHarnessModel(config);
		driver = 'live';
	}

	const startedAt = now();
	const stamp = startedAt.toISOString().replace(/[:.]/g, '-');
	const outDir = path.join(options.out, stamp);
	const rawDir = path.join(outDir, 'runs');
	const workspaceBase = deps.workspaceBase ?? path.join(os.tmpdir(), `teenva-knowledge-ab-${process.pid}`);
	await mkdir(outDir, { recursive: true });

	const service = getKnowledgeService();
	const status = service.status();
	const total = tasks.length * options.modes.length * options.runs;
	write(`Knowledge A/B: ${tasks.length} tasks x ${options.modes.join(', ')} x ${options.runs} run(s) = ${total} runs (${driver}${driver === 'live' ? `, ${modelId}` : ''}).\nWriting to ${outDir}\n`);

	const runs = await runKnowledgeAb({
		tasks,
		modes: options.modes,
		runs: options.runs,
		seed: options.seed,
		modelFor: context => modelFor({ task: context.task, mode: context.mode, rep: context.rep }),
		workspaceBase,
		service,
		rawDir,
		onRun: (record, result) => {
			write(`[${record.index + 1}/${total}] ${record.mode.padEnd(11)} ${record.taskId.padEnd(22)} r${record.rep} `
				+ `${record.errored ? `ERROR (${record.stopReason})` : `${record.completed ? 'completed' : 'not-completed'} ${record.complied ? 'complied' : 'VIOLATED'}`} `
				+ `turns=${record.turns} ${(result.latencyMs / 1000).toFixed(1)}s\n`);
		},
	});
	const records = runs.map(run => run.record);

	const meta: AbMeta = {
		generatedAt: startedAt.toISOString(),
		driver,
		modelId,
		...(endpoint ? { endpoint } : {}),
		runs: options.runs,
		modes: options.modes,
		seed: options.seed,
		taskIds: tasks.map(task => task.id),
		packHash: status.packHash,
		packVersion: status.packVersion,
		notes: [
			'Local floor only: the bundled pack, no backend, no organisation or project rules. This is what any third-party model gets; the production backend adds retrieval on top.',
			'The harness offers no `best_practices` tool, so the push-only protocol variant is used: digest, per-turn rules, glob attach, detector lines and the finish checklist. A model that can call the tool may do better.',
			'The judges are static code checks (regular expressions over the files the run left, plus a few small executed checks for "completed"). A pattern can miss a violation written in an unusual way and can flag a safe one; see knowledge-eval.md.',
			`${options.runs} repetition(s) per task and mode over ${tasks.length} tasks: small samples. Treat the counts as a direction, not a proof.`,
			`Temperature: ${temperature ?? 'n/a'}. Shuffle seed ${options.seed}. Both arms of a task run in the same workspace path.`,
		],
	};
	const report = buildAbReport(records, meta);
	const markdown = abMarkdown(report);
	const json = abJson(report);
	const metaText = `${JSON.stringify({ ...meta, env: envSummary(env, options), command: 'npm run harness:knowledge' }, null, 2)}\n`;
	for (const [label, text] of [['report.md', markdown], ['report.json', json], ['meta.json', metaText]] as const) {
		assertNoSecret(text, key, label);
	}
	await writeFile(path.join(outDir, 'report.md'), markdown, 'utf8');
	await writeFile(path.join(outDir, 'report.json'), json, 'utf8');
	await writeFile(path.join(outDir, 'meta.json'), metaText, 'utf8');

	const complied = report.comparisons.map(c => `${c.mode}: complied gained ${c.complied.gained}, lost ${c.complied.lost}`).join('; ');
	write(`\n${report.modes.map(m => `${m.mode}: completed ${(m.completedRate * 100).toFixed(1)}%, complied ${(m.compliedRate * 100).toFixed(1)}%, both ${(m.bothRate * 100).toFixed(1)}% (${m.valid} runs, ${m.errored} errored)`).join('\n')}\n${complied}\nReport: ${path.join(outDir, 'report.md')}\n`);
	return { outDir, markdown, records };
}

/** The scheme, host and port of a URL, nothing else (a path or query could carry a token). */
export function safeOrigin(url: string): string | undefined {
	try {
		return new URL(url).origin;
	} catch {
		return undefined;
	}
}

/** Which settings the run used. Names and plain values only; the key and the URL are never copied. */
function envSummary(env: NodeJS.ProcessEnv, options: AbCliOptions): Record<string, string> {
	return {
		TEENVA_AB_RUNS: String(options.runs),
		TEENVA_AB_MODES: options.modes.join(','),
		TEENVA_AB_TASKS: options.only.join(',') || '(all)',
		TEENVA_AB_SEED: String(options.seed),
		TEENVA_HARNESS_MODEL: env.TEENVA_HARNESS_MODEL?.trim() || '(default teenva-ai)',
		TEENVA_HARNESS_TEMPERATURE: env.TEENVA_HARNESS_TEMPERATURE?.trim() || '(default 0)',
		TEENVA_HARNESS_KEY: env.TEENVA_HARNESS_KEY ? '(set, not recorded)' : '(not set)',
		TEENVA_HARNESS_URL: env.TEENVA_HARNESS_URL ? '(set, only the origin is recorded)' : '(not set)',
	};
}

if (import.meta.url === `file://${process.argv[1]}`) {
	runAbCli(process.argv.slice(2)).then(() => process.exit(0), error => {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(error instanceof AbUsageError ? 2 : 1);
	});
}
