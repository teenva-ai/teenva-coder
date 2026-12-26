import assert from 'node:assert/strict';
import test from 'node:test';
import { findProjectChecks, projectCheckHint } from '../src/project-checks.ts';
import { VerificationTracker } from '../src/verification.ts';
import { NO_PROGRESS_NOTE, ProgressWatch, isBugReport } from '../src/work-habits.ts';

const fsOf = (files: Record<string, string>) => ({ exists: async (name: string) => name in files, read: async (name: string) => files[name] });

test('names the commands of the package that holds the changed file', async () => {
	const files = {
		'pnpm-lock.yaml': '', 'package.json': '{"scripts":{"build":"tsc -b"}}',
		'packages/a/package.json': '{"scripts":{"test":"node --test","typecheck":"tsc --noEmit"}}',
	};
	const checks = await findProjectChecks(['packages/a/src/x.ts'], fsOf(files));
	assert.deepEqual(checks, { hasManifest: true, cwd: 'packages/a', test: 'pnpm test', typecheck: 'pnpm run typecheck', build: undefined });
	assert.equal(projectCheckHint(checks, true), 'get_errors on those files, then the related tests with `pnpm test` in packages/a');
	assert.equal(projectCheckHint(await findProjectChecks(['src/x.ts'], fsOf(files)), false), '`pnpm run build`');
});

test('avoids commands that do not end or only fail', async () => {
	assert.equal((await findProjectChecks(['a.ts'], fsOf({ 'package.json': '{"scripts":{"test":"vitest"}}' }))).test, 'npx vitest run');
	const init = await findProjectChecks(['a.ts'], fsOf({ 'package.json': '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1","build":"vite build --watch"}}' }));
	assert.deepEqual([init.hasManifest, init.test, init.build], [true, undefined, undefined]);
	assert.equal(projectCheckHint(init, true), undefined);
});

test('knows Python, Go and Rust, and a folder with nothing to run', async () => {
	assert.equal((await findProjectChecks(['app/x.py'], fsOf({ 'pyproject.toml': '[tool.pytest]' }))).test, 'python3 -m pytest');
	assert.equal((await findProjectChecks(['x.go'], fsOf({ 'go.mod': '' }))).test, 'go test ./...');
	assert.equal((await findProjectChecks(['src/x.rs'], fsOf({ 'Cargo.toml': '' }))).test, 'cargo test');
	assert.equal((await findProjectChecks(['x.ts'], fsOf({}))).hasManifest, false);
	assert.equal((await findProjectChecks([], fsOf({ 'package.json': '{}' }))).hasManifest, false);
});

test('tells a bug report from other requests', () => {
	for (const text of ['The login page crashes on Safari', '`npm test` fails. Find out why', 'the total is wrong, I get the wrong total', 'Saving does not work anymore', 'I get an error when I open settings', "the button isn't working, it doesn't respond"]) {
		assert.equal(isBugReport(text), true, text);
	}
	for (const text of ['Rename getUser to findUser', 'Add error handling to the parser', 'Create an exception class', 'Fix the typo in the title', 'What does this crash handler do?', 'Update the readme']) {
		assert.equal(isBugReport(text), false, text);
	}
});

test('notices a turn that goes in circles, also with alternating calls and changing durations', () => {
	const watch = new ProgressWatch();
	const notes: Array<string | undefined> = [];
	for (let round = 0; round < 3; round++) {
		notes.push(watch.note('search', 'no matches', false), watch.note('run_terminal', `1 failed in ${round}.2s`, false));
	}
	assert.deepEqual(notes, [undefined, undefined, undefined, undefined, undefined, NO_PROGRESS_NOTE]);
});

test('new output or an edit counts as progress, and there are at most two notes', () => {
	const watch = new ProgressWatch();
	for (let index = 0; index < 20; index++) {
		assert.equal(watch.note('read_file', `part ${index}`, false), undefined);
	}
	for (let index = 0; index < 20; index++) {
		assert.equal(watch.note('run_terminal', '1 failed', false), undefined);
		assert.equal(watch.note('edit', 'ok', true), undefined);
	}
	const count = Array.from({ length: 40 }, () => watch.note('search', 'same', false)).filter(Boolean).length;
	assert.equal(count, 2);
});

test('asks for the cause once, after the first failed check', () => {
	const tracker = new VerificationTracker();
	const check = (text: string) => tracker.afterTool('run_in_terminal', { command: 'npm test' }, text, false);
	check('ok');
	assert.equal(tracker.takeFirstFailure(), false);
	check('1 failed');
	assert.equal(tracker.takeFirstFailure(), true);
	assert.equal(tracker.takeFirstFailure(), false);
	check('ok');
	check('1 failed');
	assert.equal(tracker.takeFirstFailure(), false);
});
