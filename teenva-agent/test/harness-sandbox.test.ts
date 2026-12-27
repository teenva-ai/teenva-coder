import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempDirBuildRunner } from '../src/harness/build-judge.ts';
import { loadHarnessTasks } from '../src/harness/loader.ts';
import { useSandbox } from '../src/harness/sandbox.ts';
import { MemoryHost } from '../src/memory-host.ts';

const dockerReady = spawnSync('docker', ['image', 'inspect', 'node:20-bookworm-slim'], { stdio: 'ignore' }).status === 0;

test('commands, run_tests and deletes of a task really happen, and nothing gets out', { skip: !dockerReady && 'needs Docker and node:20-bookworm-slim' }, async () => {
	const host = new MemoryHost('/repo');
	host.files.set('/repo/package.json', '{"type":"module","scripts":{"test":"node --test"}}');
	host.files.set('/repo/a.test.js', 'import test from "node:test"; test("x", () => { throw new Error("boom"); });');
	useSandbox(host);
	const failed = await host.runArgv!('node', ['--test', 'a.test.js']);
	assert.notEqual(failed.exitCode, 0);
	assert.match(failed.output, /boom/);
	const piped = await host.runCommand('npm test 2>&1 | head -4; echo made > new.txt; rm a.test.js; ls /home/teenva 2>&1; cat /sys/class/net/*/operstate; ls /sys/class/net');
	assert.equal(host.files.get('/repo/new.txt'), 'made\n');
	assert.equal(host.files.has('/repo/a.test.js'), false);
	assert.match(piped.output, /No such file or directory/);
	assert.doesNotMatch(piped.output, /\beth0\b/);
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
