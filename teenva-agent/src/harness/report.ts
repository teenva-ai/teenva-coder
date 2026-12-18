import { formatScorePercent } from './score.ts';
import type { HarnessScorecard } from './types.ts';

export function reportJson(scorecard: HarnessScorecard): string {
	return `${JSON.stringify(scorecard, null, 2)}\n`;
}

export function reportMarkdown(scorecard: HarnessScorecard): string {
	const lines: string[] = [
		'# Agent harness scorecard',
		'',
		`Generated: ${scorecard.generatedAt}`,
		`Driver: ${scorecard.driver}`,
		'',
		'| Metric | Score |',
		'| --- | --- |',
		`| Pass rate | ${scorecard.passed}/${scorecard.total} (${formatScorePercent(scorecard.passRate)}) |`,
		`| Multi-file rate | ${formatScorePercent(scorecard.multiFileRate)} |`,
		`| Refuse rate | ${formatScorePercent(scorecard.refuseRate)} |`,
		`| Test pass rate | ${formatScorePercent(scorecard.testPassRate)} |`,
		...compileRow(scorecard),
		...(scorecard.verifyNudges !== undefined ? [`| Verify nudges | ${scorecard.verifyNudges} |`] : []),
		...(scorecard.contextPrecision !== undefined ? [`| Context precision | ${formatScorePercent(scorecard.contextPrecision)} |`] : []),
		...(scorecard.contextRecall !== undefined ? [`| Context recall | ${formatScorePercent(scorecard.contextRecall)} |`] : []),
		...knowledgeRows(scorecard),
		'',
		'| Task | Teenva | Cursor | Turns | Latency | Stop | Verify nudges | Failure labels | Compile % |',
		'| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
	];
	for (const task of scorecard.tasks) {
		const cursor = task.task.cursorScore ?? 'unscored';
		lines.push(
			`| ${task.task.id} | ${task.passed ? 'pass' : 'fail'} | ${cursor} | ${task.turns} | ${task.latencyMs}ms | ${task.stopReason} | ${task.verifyNudges ?? 0} | ${task.failureLabels.join(', ') || '-'} | ${compileCell(task)} |`,
		);
	}
	lines.push(...knowledgeSection(scorecard));
	const counts = Object.entries(scorecard.failureCounts);
	lines.push('', '## Failure labels', '');
	if (counts.length === 0) {
		lines.push('No run failed a judge.');
	} else {
		lines.push('| Label | Runs |', '| --- | --- |');
		for (const [label, count] of counts.sort((a, b) => b[1] - a[1])) {
			lines.push(`| ${label} | ${count} |`);
		}
	}
	lines.push('');
	return `${lines.join('\n')}\n`;
}

/** Overall compile success row. Absent when no task has a `buildPasses` judge. */
function compileRow(scorecard: HarnessScorecard): string[] {
	if (scorecard.compileSuccess === undefined) {
		return [];
	}
	const counts = scorecard.compileCounts;
	const detail = counts ? ` (${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped)` : '';
	return [`| Compile success | ${scorecard.compileSuccess === null ? 'n/a' : formatScorePercent(scorecard.compileSuccess)}${detail} |`];
}

/** Per-task cell: 100.0% or 0.0% when the build ran, `skipped` when it could not, `-` when the task has no build judge. */
function compileCell(task: HarnessScorecard['tasks'][number]): string {
	if (task.compileSuccess === undefined) {
		return '-';
	}
	return task.compileSuccess === null ? 'skipped' : formatScorePercent(task.compileSuccess);
}

/** Overall knowledge rows. Absent when no run had a `knowledge` option. */
function knowledgeRows(scorecard: HarnessScorecard): string[] {
	const summary = scorecard.knowledge;
	if (!summary) {
		return [];
	}
	return [
		`| Knowledge mode | ${summary.modes.join(', ')} |`,
		`| Knowledge rules shown | ${summary.rulesShown} over ${summary.runs} run(s) |`,
		`| Knowledge detector findings | ${summary.detectorFindings} |`,
		`| Knowledge finish checklist shown | ${summary.checklistShown}/${summary.runs} |`,
		`| Knowledge tokens injected | ${summary.injectedTokens} |`,
	];
}

/** Per-task knowledge table. Absent when no run had a `knowledge` option. */
function knowledgeSection(scorecard: HarnessScorecard): string[] {
	const runs = scorecard.tasks.filter(task => task.knowledge !== undefined);
	if (runs.length === 0) {
		return [];
	}
	const lines = [
		'',
		'## Knowledge',
		'',
		'| Task | Knowledge | Rules shown | Detector findings | Finish checklist | Protocol tok | Digest tok | Turn tok | Tool tok | Injected tok |',
		'| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
	];
	for (const task of runs) {
		const info = task.knowledge!;
		const shown = shownCell(info);
		const detectors = info.detectorFindings === 0 ? '0' : `${info.detectorFindings}: ${info.detectorRuleIds.join(', ') || '?'}`;
		lines.push(
			`| ${task.task.id} | ${info.mode} | ${shown} | ${detectors} | ${info.checklistShown ? 'yes' : 'no'} | ${info.protocolTokens} | ${info.digestTokens} | ${info.turnTokens} | ${info.toolTokens} | ${info.injectedTokens} |`,
		);
	}
	return lines;
}

/** Rules shown, by channel. The digest is a long list that is the same for a stack, so it is a count (the ids are in the JSON). */
function shownCell(info: NonNullable<HarnessScorecard['tasks'][number]['knowledge']>): string {
	const byVia = new Map<string, string[]>();
	for (const id of info.shownRuleIds) {
		const via = info.shownVia[id] ?? '?';
		byVia.set(via, [...(byVia.get(via) ?? []), id]);
	}
	const parts = [...byVia].map(([via, ids]) => via === 'digest' ? `digest: ${ids.length} rules` : `${via}: ${ids.join(', ')}`);
	return parts.join('; ') || '-';
}
