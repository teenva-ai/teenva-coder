import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { tempDirBuildRunner } from '../src/harness/build-judge.ts';
import { parseHarnessTask } from '../src/harness/loader.ts';

// Validates lesson evaluation tasks and writes them as harness fixtures. See README.md.
const root = import.meta.dirname;
const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
const out = outAt >= 0 ? path.resolve(args.splice(outAt, 2)[1]!) : undefined;
const [onlyBank, onlyName] = args;

async function readTree(dir: string, prefix = ''): Promise<Record<string, string>> {
	const files: Record<string, string> = {};
	if (!existsSync(dir)) {
		return files;
	}
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if (entry.name === '__pycache__') {
			continue;
		}
		const rel = prefix + entry.name;
		if (entry.isDirectory()) {
			Object.assign(files, await readTree(path.join(dir, entry.name), `${rel}/`));
		} else {
			files[rel] = await readFile(path.join(dir, entry.name), 'utf8');
		}
	}
	return files;
}

let bad = 0;
let good = 0;
for (const bank of ['timeout', 'bugfix', 'rename']) {
	if (onlyBank && bank !== onlyBank) {
		continue;
	}
	for (const name of (await readdir(path.join(root, bank))).sort()) {
		if (onlyName && name !== onlyName) {
			continue;
		}
		const dir = path.join(root, bank, name);
		const problems: string[] = [];
		try {
			const meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8'));
			const files = await readTree(path.join(dir, 'files'));
			const solution = await readTree(path.join(dir, 'solution'));
			const wrong = await readTree(path.join(dir, 'wrong'));
			const python = existsSync(path.join(dir, 'check.py'));
			const source = await readFile(path.join(dir, python ? 'check.py' : 'check.mjs'), 'utf8');
			const file = python ? '.lesson_check.py' : '.lesson-check.mjs';
			// The agent never sees the check. It is only written next to the final code after the run.
			const command = `echo ${Buffer.from(source).toString('base64')} | base64 -d > ${file} && ${python ? 'PYTHONPATH=. python3 -B' : 'node'} ${file}`;
			const run = (overlay: Record<string, string>, cmd = command) =>
				tempDirBuildRunner({ command: cmd, cwd: '/repo', files: { ...files, ...overlay }, timeoutMs: 30_000 });
			if (Object.keys(files).length < 3) { problems.push('fewer than 3 files'); }
			if (!Object.keys(solution).length || !Object.keys(wrong).length) { problems.push('solution/ or wrong/ is empty'); }
			if ((await run({})).exitCode === 0) { problems.push('the check passes with nothing fixed'); }
			const fixed = await run(solution);
			if (fixed.exitCode !== 0) { problems.push(`the check fails on the solution: ${fixed.output.slice(-400)}`); }
			if ((await run(wrong)).exitCode === 0) { problems.push('the check accepts wrong/'); }
			const test = files['package.json'] ? 'npm test' : 'python3 -m unittest';
			const tests = await run(solution, test);
			if (tests.exitCode !== 0) { problems.push(`${test} fails on the solution: ${tests.output.slice(-300)}`); }
			const task = {
				id: `lesson-eval-${bank}-${name}`, title: meta.title, prompt: meta.prompt, mode: 'agent', tags: ['live', 'lesson', bank],
				files, realCommands: true, maxTurns: 24, judges: [{ type: 'buildPasses', command, role: 'functional' }],
			};
			parseHarnessTask(task);
			if (out && !problems.length) {
				await mkdir(path.join(out, task.id), { recursive: true });
				await writeFile(path.join(out, task.id, 'task.json'), JSON.stringify(task, null, 2));
			}
		} catch (error) {
			problems.push(error instanceof Error ? error.message : String(error));
		}
		problems.length ? bad++ : good++;
		if (problems.length) {
			console.log(`BAD ${bank}/${name}\n  - ${problems.join('\n  - ')}`);
		}
	}
}
console.log(`${good} valid, ${bad} bad`);
process.exit(bad ? 1 : 0);
