import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SYSTEM_PROMPT } from '../prompt.ts';
import { liveHarnessConfig, liveHarnessModel } from './live.ts';
import { loadHarnessTasks } from './loader.ts';
import { runHarness } from './runner.ts';
import { formatScorePercent } from './score.ts';
import type { HarnessScorecard } from './types.ts';

/**
 * A prompt change is a release change. The baseline file records the hash of the prompt it was scored with and
 * the live-harness rates. `npm run prompt:eval` re-runs the live tasks and fails on a regression; the unit test
 * fails when SYSTEM_PROMPT no longer matches the hash in the baseline, so a prompt edit cannot ship unscored.
 */

export interface PromptBaseline {
	promptHash: string;
	/** The server-side addendum the baseline was scored with (`off` when none). */
	addendum: string;
	recordedAt: string;
	runs: number;
	total: number;
	passRate: number;
	multiFileRate: number;
	testPassRate: number;
}

export interface BaselineComparison {
	ok: boolean;
	promptChanged: boolean;
	problems: string[];
}

export const DEFAULT_TOLERANCE = 0.1;

export function promptHash(prompt: string = SYSTEM_PROMPT): string {
	return createHash('sha256').update(prompt).digest('hex').slice(0, 16);
}

export function averageRates(scorecards: readonly HarnessScorecard[]): Pick<PromptBaseline, 'total' | 'passRate' | 'multiFileRate' | 'testPassRate'> {
	const mean = (pick: (card: HarnessScorecard) => number) => scorecards.length === 0
		? 0
		: scorecards.reduce((sum, card) => sum + pick(card), 0) / scorecards.length;
	return {
		total: scorecards[0]?.total ?? 0,
		passRate: mean(card => card.passRate),
		multiFileRate: mean(card => card.multiFileRate),
		testPassRate: mean(card => card.testPassRate),
	};
}

export function baselineFrom(scorecards: readonly HarnessScorecard[], addendum: string, now: Date = new Date(), prompt: string = SYSTEM_PROMPT): PromptBaseline {
	return { promptHash: promptHash(prompt), addendum, recordedAt: now.toISOString(), runs: scorecards.length, ...averageRates(scorecards) };
}

/** A candidate run regresses when a rate falls more than `tolerance` below the baseline. */
export function compareToBaseline(candidate: PromptBaseline, baseline: PromptBaseline, tolerance: number = DEFAULT_TOLERANCE): BaselineComparison {
	const problems: string[] = [];
	for (const [label, key] of [['pass rate', 'passRate'], ['multi-file rate', 'multiFileRate'], ['test pass rate', 'testPassRate']] as const) {
		if (candidate[key] < baseline[key] - tolerance) {
			problems.push(`${label} ${formatScorePercent(candidate[key])} is below the baseline ${formatScorePercent(baseline[key])} by more than ${formatScorePercent(tolerance)}`);
		}
	}
	return { ok: problems.length === 0, promptChanged: candidate.promptHash !== baseline.promptHash, problems };
}

export function baselineStatus(baseline: PromptBaseline | undefined, prompt: string = SYSTEM_PROMPT): { scored: boolean; detail: string } {
	if (!baseline) {
		return { scored: false, detail: 'no prompt baseline recorded. Run `npm run prompt:eval -- --update-baseline` against the live server.' };
	}
	const current = promptHash(prompt);
	if (baseline.promptHash !== current) {
		return { scored: false, detail: `SYSTEM_PROMPT changed (hash ${current}, baseline ${baseline.promptHash}). Run \`npm run prompt:eval\` and, if it passes, \`-- --update-baseline\`.` };
	}
	return { scored: true, detail: `baseline ${baseline.promptHash} recorded ${baseline.recordedAt}` };
}

export async function readBaseline(file: string): Promise<PromptBaseline | undefined> {
	try {
		const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<PromptBaseline>;
		return typeof parsed.promptHash === 'string' && typeof parsed.passRate === 'number' ? parsed as PromptBaseline : undefined;
	} catch {
		return undefined;
	}
}

export const BASELINE_FILE = 'harness-live/baseline.json';

function flag(argv: string[], name: string): string | undefined {
	const index = argv.indexOf(name);
	return index >= 0 ? argv[index + 1] : undefined;
}

/**
 * `npm run prompt:eval [-- --runs 3] [-- --update-baseline]`. Needs TEENVA_HARNESS_LIVE=1 and TEENVA_HARNESS_URL
 * (and TEENVA_HARNESS_KEY). Set TEENVA_HARNESS_ADDENDUM=v2 to score a server-side addendum version.
 */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
	const live = liveHarnessConfig();
	if (!live) {
		process.stderr.write('prompt:eval needs a live model. Set TEENVA_HARNESS_LIVE=1 and TEENVA_HARNESS_URL.\n');
		return 2;
	}
	const runs = Math.max(1, Math.min(10, Number(flag(argv, '--runs')) || 1));
	const tasks = await loadHarnessTasks(path.resolve('harness-live'));
	const scorecards: HarnessScorecard[] = [];
	for (let run = 1; run <= runs; run++) {
		const scorecard = await runHarness({ tasks, model: liveHarnessModel(live) });
		scorecards.push(scorecard);
		process.stdout.write(`run ${run}/${runs}: ${scorecard.passed}/${scorecard.total} passed (${formatScorePercent(scorecard.passRate)})\n`);
	}
	const candidate = baselineFrom(scorecards, live.promptAddendum ?? 'off');
	const file = path.resolve(flag(argv, '--baseline') ?? BASELINE_FILE);
	if (argv.includes('--update-baseline')) {
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(file, `${JSON.stringify(candidate, null, '\t')}\n`);
		process.stdout.write(`Baseline written to ${file}: pass ${formatScorePercent(candidate.passRate)}, prompt ${candidate.promptHash}, addendum ${candidate.addendum}.\n`);
		return 0;
	}
	const baseline = await readBaseline(file);
	if (!baseline) {
		process.stderr.write(`${baselineStatus(undefined).detail}\n`);
		return 2;
	}
	const comparison = compareToBaseline(candidate, baseline, Number(flag(argv, '--tolerance')) || DEFAULT_TOLERANCE);
	process.stdout.write(`pass ${formatScorePercent(candidate.passRate)} vs baseline ${formatScorePercent(baseline.passRate)}; prompt ${comparison.promptChanged ? 'changed' : 'unchanged'}.\n`);
	for (const problem of comparison.problems) {
		process.stdout.write(`REGRESSION: ${problem}\n`);
	}
	return comparison.ok ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	main().then(code => process.exit(code), error => {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(1);
	});
}
