import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { reportJson, reportMarkdown } from './report.ts';
import type { HarnessScorecard } from './types.ts';

/** Writes `scorecard.json` and `scorecard.md` into `outDir`. Returns the two paths. */
export async function writeHarnessReports(
	scorecard: HarnessScorecard,
	outDir: string,
): Promise<{ json: string; markdown: string }> {
	await mkdir(outDir, { recursive: true });
	const json = path.join(outDir, 'scorecard.json');
	const markdown = path.join(outDir, 'scorecard.md');
	await writeFile(json, reportJson(scorecard), 'utf8');
	await writeFile(markdown, reportMarkdown(scorecard), 'utf8');
	return { json, markdown };
}
