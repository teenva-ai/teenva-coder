/**
 * Command line twin of `backend/knowledge/tools/detectors.py`, used by the agreement test (CI) and for debugging:
 *
 *     node --experimental-strip-types src/knowledge/detectors/cli.ts --pack PACK.json [--root DIR] FILE...   # {path: [[id, line], ...]}
 *     node --experimental-strip-types src/knowledge/detectors/cli.ts --pack PACK.json --fixtures            # exit 1 on a bad fixture
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { KnowledgeDetector } from '../api.ts';
import { fixtureProblems, scanFile } from './run.ts';

export function runDetectorCli(argv: string[], out: (text: string) => void, err: (text: string) => void): number {
	const flag = (name: string): string | undefined => {
		const index = argv.indexOf(name);
		return index >= 0 ? argv[index + 1] : undefined;
	};
	const packPath = flag('--pack');
	if (!packPath) {
		err('--pack is required\n');
		return 2;
	}
	const pack = JSON.parse(fs.readFileSync(packPath, 'utf8')) as { detectors?: { items?: KnowledgeDetector[] } };
	const items = pack.detectors?.items ?? [];
	if (argv.includes('--fixtures')) {
		const problems = fixtureProblems(items);
		for (const line of problems) {
			err(`${line}\n`);
		}
		out(`${items.length} detectors, ${problems.length} problem(s)\n`);
		return problems.length > 0 ? 1 : 0;
	}
	const root = path.resolve(flag('--root') ?? process.cwd());
	const skip = new Set(['--pack', '--root']);
	const files = argv.filter((arg, index) => !arg.startsWith('--') && !skip.has(argv[index - 1] ?? ''));
	const result: Record<string, Array<[string, number]>> = {};
	for (const name of files) {
		let text: string;
		try {
			text = fs.readFileSync(name).toString('utf8');
		} catch {
			continue;
		}
		const resolved = path.resolve(name);
		const rel = resolved.startsWith(`${root}${path.sep}`) ? path.relative(root, resolved) : name;
		const found = scanFile(items, rel, text);
		if (found.length > 0) {
			result[rel] = found.map(finding => [finding.id, finding.line]);
		}
	}
	const sorted = Object.fromEntries(Object.keys(result).sort().map(key => [key, result[key]]));
	out(`${JSON.stringify(sorted)}\n`);
	return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = runDetectorCli(process.argv.slice(2), text => process.stdout.write(text), text => process.stderr.write(text));
}
