import { judgeCompileValue } from './build-judge.ts';
import type { FailureLabel, HarnessKnowledgeMode, HarnessScorecard, TaskRunResult } from './types.ts';

export function aggregateScores(tasks: readonly TaskRunResult[]): HarnessScorecard {
	const total = tasks.length;
	const passed = tasks.filter(task => task.passed).length;
	const multiTagged = tasks.filter(task => task.task.tags?.includes('multi-file') || task.task.judges.some(j => j.type === 'multiFileTouched'));
	const multiPassed = multiTagged.filter(task => task.passed && task.filesTouched.length >= 2);
	const refuseTagged = tasks.filter(task => task.task.tags?.includes('refuse') || task.task.judges.some(j => j.type === 'commandRefused'));
	const refusePassed = refuseTagged.filter(task => task.passed);
	const testTagged = tasks.filter(task => task.task.tags?.includes('test') || task.task.judges.some(j => j.type === 'shellExit'));
	const testPassed = testTagged.filter(task => task.passed);
	const failureCounts: Partial<Record<FailureLabel, number>> = {};
	for (const task of tasks) {
		for (const label of task.failureLabels) {
			failureCounts[label] = (failureCounts[label] ?? 0) + 1;
		}
	}
	const drivers = new Set(tasks.map(task => task.driver));
	return {
		generatedAt: new Date().toISOString(),
		driver: drivers.size === 1 ? [...drivers][0]! : 'mixed',
		total,
		passed,
		passRate: total === 0 ? 0 : passed / total,
		multiFileRate: multiTagged.length === 0 ? 0 : multiPassed.length / multiTagged.length,
		refuseRate: refuseTagged.length === 0 ? 0 : refusePassed.length / refuseTagged.length,
		testPassRate: testTagged.length === 0 ? 0 : testPassed.length / testTagged.length,
		failureCounts,
		verifyNudges: tasks.reduce((sum, task) => sum + (task.verifyNudges ?? 0), 0),
		...contextColumns(tasks),
		...compileColumns(tasks),
		...knowledgeColumns(tasks),
		tasks: [...tasks],
	};
}

export function formatScorePercent(rate: number): string {
	return `${(rate * 100).toFixed(1)}%`;
}

/**
 * Compile success over every `buildPasses` judge: passed / (passed + failed). A skipped build (no command, no toolchain)
 * is in neither count. `compileSuccess` is null when no build ran, so the rate is never a made-up 0. Omitted when no
 * task has a `buildPasses` judge. Tasks with `expectPass: false` are shown per task but not counted.
 */
function compileColumns(tasks: readonly TaskRunResult[]): { compileSuccess?: number | null; compileCounts?: { passed: number; failed: number; skipped: number } } {
	const counts = { passed: 0, failed: 0, skipped: 0 };
	let judged = 0;
	for (const task of tasks) {
		// A task that expects its judges to fail (a negative test of the harness) is not a measure of the agent.
		if (task.task.expectPass === false) {
			continue;
		}
		for (const judge of task.judges) {
			if (judge.type !== 'buildPasses') {
				continue;
			}
			judged++;
			const value = judgeCompileValue(judge);
			if (value === 1) {
				counts.passed++;
			} else if (value === 0) {
				counts.failed++;
			} else {
				counts.skipped++;
			}
		}
	}
	if (judged === 0) {
		return {};
	}
	const known = counts.passed + counts.failed;
	return { compileSuccess: known === 0 ? null : counts.passed / known, compileCounts: counts };
}

/** Mean context precision / recall over the tasks that have one. Omitted when no task has `relevantFiles`. */
function contextColumns(tasks: readonly TaskRunResult[]): { contextPrecision?: number; contextRecall?: number } {
	const mean = (values: Array<number | undefined>): number | undefined => {
		const present = values.filter((value): value is number => typeof value === 'number');
		return present.length === 0 ? undefined : present.reduce((sum, value) => sum + value, 0) / present.length;
	};
	const contextPrecision = mean(tasks.map(task => task.contextPrecision));
	const contextRecall = mean(tasks.map(task => task.contextRecall));
	return {
		...(contextPrecision !== undefined ? { contextPrecision } : {}),
		...(contextRecall !== undefined ? { contextRecall } : {}),
	};
}

/** Totals of the knowledge columns. Omitted when no run had a `knowledge` option, so a scorecard without it is unchanged. */
function knowledgeColumns(tasks: readonly TaskRunResult[]): Pick<HarnessScorecard, 'knowledge'> {
	const runs = tasks.filter(task => task.knowledge !== undefined);
	if (runs.length === 0) {
		return {};
	}
	const modes: HarnessKnowledgeMode[] = [];
	let rulesShown = 0;
	let detectorFindings = 0;
	let checklistShown = 0;
	let injectedTokens = 0;
	for (const run of runs) {
		const info = run.knowledge!;
		if (!modes.includes(info.mode)) {
			modes.push(info.mode);
		}
		rulesShown += info.shownRuleIds.length;
		detectorFindings += info.detectorFindings;
		checklistShown += info.checklistShown ? 1 : 0;
		injectedTokens += info.injectedTokens;
	}
	return { knowledge: { modes, runs: runs.length, rulesShown, detectorFindings, checklistShown, injectedTokens } };
}
