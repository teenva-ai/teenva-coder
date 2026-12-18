import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { contextUsageReportSection } from './code-index/context-usage.ts';
import { aggregateBuildRate, formatBuildRate, formatMetricsSummary, parseMetricsJsonl, summarizeMetrics, type MetricsSummary } from './turn-timing.ts';

/**
 * `npm run metrics [-- <file-or-dir> ...]`
 * Summarizes `.teenva/sessions/*.metrics.jsonl`: where the time of each session went.
 */
export async function main(argv: string[] = process.argv.slice(2), write: (text: string) => void = text => { process.stdout.write(text); }): Promise<number> {
	const targets = argv.length > 0 ? argv : [path.join('.teenva', 'sessions')];
	const files: string[] = [];
	for (const target of targets) {
		files.push(...await metricsFiles(path.resolve(target)));
	}
	if (files.length === 0) {
		write('No *.metrics.jsonl files found.\n');
		return 1;
	}
	const summaries: MetricsSummary[] = [];
	for (const file of files) {
		const summary = summarizeMetrics(parseMetricsJsonl(await readFile(file, 'utf8')));
		summaries.push(summary);
		write(`${formatMetricsSummary(path.basename(file), summary)}\n`);
	}
	write(`\n${formatBuildRate(aggregateBuildRate(summaries))}\n`);
	// Aggregate lines of other sections (for example `formatContextUsage`) go here, after the compile rate.
	const roots = new Set<string>([process.cwd(), ...targets.map(target => path.resolve(target)).map(target => { const at = target.indexOf(`${path.sep}.teenva${path.sep}`); return at >= 0 ? target.slice(0, at) : target; })]);
	for (const root of roots) {
		const section = await contextUsageReportSection(root);
		if (section) {
			write(`\n${section}\n`);
		}
	}
	return 0;
}

export async function metricsFiles(target: string): Promise<string[]> {
	if (target.endsWith('.metrics.jsonl')) {
		return [target];
	}
	try {
		const names = await readdir(target);
		return names.filter(name => name.endsWith('.metrics.jsonl')).sort().map(name => path.join(target, name));
	} catch {
		return [];
	}
}

if (import.meta.url === `file://${process.argv[1]}`) {
	main().then(code => process.exit(code), error => {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(1);
	});
}
