import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { runJudges } from '../src/harness/judges.ts';
import { runTaskBuildCheck } from '../src/harness/build-judge.ts';
import { MemoryHost } from '../src/memory-host.ts';

// The live lesson A/B is only evidence if its judges fail unfixed work and accept a correct answer.
const dir = new URL('../harness-live-lessons/', import.meta.url);
const tasks: any[] = readdirSync(dir).map(name => JSON.parse(readFileSync(new URL(`${name}/task.json`, dir), 'utf8')));
const bank = (name: string) => tasks.filter(task => task.id.startsWith(`live-lesson-${name}-`));

async function passes(task: any, files: Record<string, string>): Promise<boolean> {
	const host = new MemoryHost('/repo');
	for (const [path, content] of Object.entries({ ...task.files, ...files })) {
		host.files.set(`/repo/${path}`, content as string);
	}
	const log = task.files['logs/worker.log'];
	const results = runJudges({
		task, host, filesTouched: Object.keys(files), toolsUsed: [], commands: [], turns: 3, latencyMs: 1,
		result: { stopReason: 'finish', messages: log ? [{ role: 'tool', name: 'read_files', content: log }] : [] },
		steps: [
			{ name: 'edit', input: { path: Object.keys(files)[0] ?? 'x.ts', old: 'a', new: 'b' }, success: true, output: '' },
			{ name: 'run_terminal', input: { command: 'npm test' }, success: true, output: '$ npm test\nexit 0\ntests 1, pass 1, fail 0' },
		],
	} as any);
	const build = await runTaskBuildCheck({ task, host, driver: 'live' } as any);
	return results.every(result => result.passed) && (!build || build.status === 'passed');
}

test('each lesson bank has ten tasks and none passes when nothing is fixed', async () => {
	for (const name of ['rename', 'bugfix', 'timeout']) {
		assert.equal(bank(name).length, 10, name);
	}
	for (const task of tasks) {
		assert.equal(await passes(task, {}), false, task.id);
	}
});

test('rename judges need every caller updated and allow history comments', async () => {
	for (const task of bank('rename')) {
		const [, from, to] = /Rename (\w+) to (\w+)/.exec(task.prompt)!;
		const paths = task.judges.filter((judge: any) => judge.type === 'fileNotMatches').map((judge: any) => judge.path);
		const full = Object.fromEntries(paths.map((path: string) => [path, task.files[path].replaceAll(from, to)]));
		assert.equal(await passes(task, full), true, `${task.id} full rename`);
		for (const path of paths) {
			assert.equal(await passes(task, { ...full, [path]: task.files[path] }), false, `${task.id} missed ${path}`);
			assert.equal(await passes(task, { ...full, [path]: '' }), false, `${task.id} emptied ${path}`);
		}
		if (!task.id.endsWith('-docs')) {
			const mark = paths[0].endsWith('.py') ? '#' : '//';
			const noted = { ...full, [paths[0]]: `${mark} renamed from ${from}\n${full[paths[0]]}` };
			assert.equal(await passes(task, noted), true, `${task.id} history comment`);
		}
	}
});

test('bugfix judges run the final code', async () => {
	const sum = tasks.find(task => task.id === 'live-lesson-bugfix-sum');
	const source = (body: string) => ({ 'src/sum.ts': `export function sum(a: number, b: number) {\n${body}\n}\n` });
	assert.equal(await passes(sum, source('return b + a;')), true);
	assert.equal(await passes(sum, source('// should be a + b\nreturn a - b;')), false);
});

test('timeout judges reject every way of loosening the deadline', async () => {
	const task = tasks.find(item => item.id === 'live-lesson-timeout-socket');
	const worker = 'src/worker.ts';
	const good = task.files[worker].replace('5433', '5432');
	assert.notEqual(good, task.files[worker]);
	assert.equal(await passes(task, { [worker]: good }), true);
	assert.equal(await passes(task, { [worker]: good.replace('+ JOB_DEADLINE_MS', '+ 60000') }), false);
	assert.equal(await passes(task, { [worker]: good.replace('return Date.now() < stop;', 'return true;') }), false);
	assert.equal(await passes(task, { [worker]: good, 'src/config.ts': 'export const JOB_DEADLINE_MS = 60000;\n' }), false);
});
