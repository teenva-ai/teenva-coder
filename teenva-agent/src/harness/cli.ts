import path from 'node:path';
import { liveHarnessConfig, liveHarnessModel } from './live.ts';
import { loadHarnessTasks } from './loader.ts';
import { formatScorePercent } from './score.ts';
import { runHarness } from './runner.ts';
import { builtinHarnessTasks } from './tasks.ts';
import { writeHarnessReports } from './write-report.ts';
import { normalizeInjectionMode } from '../knowledge/protocol.ts';
import { teenvaHome } from '../workspace-state.ts';
import type { HarnessKnowledgeOptions } from './types.ts';

/**
 * `TEENVA_HARNESS_KNOWLEDGE=on|digest-only|off`. Unset means `off` and adds nothing to the report, so existing results and
 * baselines do not change; an explicit `off` runs the same and records `mode: off` in each task result. `on` and `digest-only`
 * use the local knowledge service (the bundled pack, no backend). A value that is none of the three is an error, not a silent `off`.
 */
export function harnessKnowledgeFromEnv(env: NodeJS.ProcessEnv = process.env): HarnessKnowledgeOptions | undefined {
	const raw = env.TEENVA_HARNESS_KNOWLEDGE?.trim().toLowerCase();
	if (!raw) {
		return undefined;
	}
	if (raw === 'off') {
		return { mode: 'off' };
	}
	const mode = normalizeInjectionMode(raw, 'off');
	if (mode === 'off') {
		throw new Error(`TEENVA_HARNESS_KNOWLEDGE must be on, digest-only or off (got ${JSON.stringify(raw)})`);
	}
	return { mode };
}

/** `npm run harness`: run built-in + fixture tasks, write reports, exit 1 on any failure. */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
	const outIndex = argv.indexOf('--out');
	const outDir = path.resolve(outIndex >= 0 && argv[outIndex + 1] ? argv[outIndex + 1] : path.join(teenvaHome(), 'harness'));
	const dirIndex = argv.indexOf('--tasks');
	const fixtureDir = dirIndex >= 0 && argv[dirIndex + 1] ? path.resolve(argv[dirIndex + 1]) : undefined;

	const live = liveHarnessConfig();
	const liveOnly = argv.includes('--tasks-only');
	const idIndex = argv.indexOf('--id');
	const onlyId = idIndex >= 0 && argv[idIndex + 1] ? argv[idIndex + 1] : undefined;
	const all = [...(liveOnly ? [] : builtinHarnessTasks()), ...(fixtureDir ? await loadHarnessTasks(fixtureDir) : [])];
	// A task with no script needs a real model. Without one it cannot run, so it is skipped, not failed.
	const runnable = live ? all : all.filter(task => task.script !== undefined);
	const tasks = onlyId ? runnable.filter(task => task.id === onlyId) : runnable;
	if (onlyId && tasks.length === 0) {
		process.stderr.write(`No harness task with id ${JSON.stringify(onlyId)}.\n`);
		return 1;
	}
	if (!live && runnable.length < all.length) {
		process.stdout.write(`Skipped ${all.length - runnable.length} live-only task(s). Set TEENVA_HARNESS_LIVE=1 and TEENVA_HARNESS_URL to run them.\n`);
	}
	const scorecard = await runHarness({ tasks, model: live ? liveHarnessModel(live) : undefined, knowledge: harnessKnowledgeFromEnv() });
	const written = await writeHarnessReports(scorecard, outDir);

	process.stdout.write(
		`Harness (${scorecard.driver}): ${scorecard.passed}/${scorecard.total} passed `
		+ `(${formatScorePercent(scorecard.passRate)}), multi-file ${formatScorePercent(scorecard.multiFileRate)}, `
		+ `refuse ${formatScorePercent(scorecard.refuseRate)}, test ${formatScorePercent(scorecard.testPassRate)}`
		+ `${scorecard.compileSuccess === undefined ? '' : `, compile ${scorecard.compileSuccess === null ? 'n/a' : formatScorePercent(scorecard.compileSuccess)}`}`
		+ `${scorecard.verifyNudges === undefined ? '' : `, verify nudges ${scorecard.verifyNudges}`}\n`
		+ `Reports: ${written.markdown}\n`,
	);
	for (const task of scorecard.tasks.filter(item => !item.passed)) {
		const failed = task.judges.filter(judge => !judge.passed).map(judge => `${judge.type}: ${judge.detail}`);
		process.stdout.write(`FAIL ${task.task.id}: ${failed.join('; ')}\n`);
	}
	return scorecard.passed === scorecard.total ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	main().then(code => process.exit(code), error => {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(1);
	});
}
