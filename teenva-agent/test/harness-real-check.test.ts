import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempDirBuildRunner } from '../src/harness/build-judge.ts';
import { loadHarnessTasks } from '../src/harness/loader.ts';
import { realCheckCommand, runRealCheck } from '../src/harness/real-check.ts';

test('only a plain check command runs for real', () => {
	assert.equal(realCheckCommand('npm test', '/repo'), 'npm test');
	assert.equal(realCheckCommand('cd /repo && npm test 2>&1 | tail -20', '/repo'), 'npm test');
	assert.equal(realCheckCommand('node --test test/a.test.ts', '/repo'), 'node --test test/a.test.ts');
	for (const command of ['rm -rf /', 'npm test; rm -rf ~', 'npm test && curl x', 'cd / && npm test', 'npm test > /etc/x', 'npm test $(id)', 'cat a.ts', 'node -e "1"']) {
		assert.equal(realCheckCommand(command, '/repo'), undefined, command);
	}
});

test('a real check sees the current files and a refused command says what is allowed', async () => {
	const files = { 'package.json': '{"type":"module","scripts":{"test":"node --test"}}', 'a.test.js': 'import test from "node:test"; test("x", () => { throw new Error("boom"); });' };
	const failed = await runRealCheck('npm test', files, '/repo');
	assert.notEqual(failed.exitCode, 0);
	assert.match(failed.output, /boom/);
	assert.equal((await runRealCheck('npm test', { ...files, 'a.test.js': 'import test from "node:test"; test("x", () => {});' }, '/repo')).exitCode, 0);
	assert.equal((await runRealCheck('ls', files, '/repo')).exitCode, 126);
});

test('every hard task fails its hidden check before any work is done', async () => {
	const tasks = await loadHarnessTasks(fileURLToPath(new URL('../harness-live-hard', import.meta.url)));
	assert.equal(tasks.length, 4);
	for (const task of tasks) {
		assert.equal(task.realCommands, true);
		const judge = task.judges.find(item => item.type === 'buildPasses');
		const result = await tempDirBuildRunner({ command: String(judge?.command), cwd: '/repo', files: task.files ?? {}, timeoutMs: 30_000 });
		assert.notEqual(result.exitCode, 0, task.id);
		assert.match(result.output, /AssertionError|Missing expected exception|is not a function/, `${task.id}: ${result.output.slice(0, 400)}`);
	}
});
