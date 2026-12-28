import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FinishGuard } from '../src/finish-guard.ts';
import { FixChecks, NEARBY_CASES, findLogFiles, isTimeoutReport, looksLikeLog, pickLogFiles } from '../src/fix-checks.ts';
import { scriptModel } from '../src/harness/script-model.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { findProjectChecks, projectCheckHint } from '../src/project-checks.ts';
import { runAgent } from '../src/runtime.ts';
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
	const ts = { 'package.json': '{}', 'tsconfig.json': '{}' };
	assert.equal((await findProjectChecks(['a.ts'], fsOf(ts))).typecheck, undefined, 'TypeScript is not installed');
	assert.equal((await findProjectChecks(['a.ts'], fsOf({ ...ts, 'node_modules/.bin/tsc': '' }))).typecheck, 'npx tsc --noEmit');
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
	check('1 failed');
	assert.equal(tracker.takeFirstFailure(), false, 'the reported problem, before any edit');
	tracker.afterTool('edit', { path: 'src/a.ts', old: 'a', new: 'b' }, 'Edited', false);
	check('ok');
	assert.equal(tracker.takeFirstFailure(), false);
	check('1 failed');
	assert.equal(tracker.takeFirstFailure(), true);
	assert.equal(tracker.takeFirstFailure(), false);
	check('ok');
	check('1 failed');
	assert.equal(tracker.takeFirstFailure(), false);
});

test('tells a timeout that has to be solved from other mentions of one', () => {
	for (const text of ['The export times out for big customers', 'Please fix the timeout in src/sync.js', 'Our build timed out again', 'I get a timeout error on login', 'Could you look at why uploads keep timing out?']) {
		assert.equal(isTimeoutReport(text), true, text);
	}
	for (const text of ['Add a timeout to the client', 'Please add a timeout option', 'Rename the option `timeout` to `deadline`', 'The option `timeout` should be renamed to `deadline`, because it is wrong', 'Set the timeout to 5 seconds', 'Fix the typo in the title']) {
		assert.equal(isTimeoutReport(text), false, text);
	}
});

test('knows a log by its content when the name does not tell', async () => {
	const log = '05:28:01.000 | INFO | started\n05:28:02.100 | WARN | slow\n05:28:05.100 | ERROR | timed out\n';
	for (const text of [log, `Output sent by hosting\n\n${log}`, '{"t":"07:00:00.1","msg":"a"}\n{"t":"07:00:01.1","msg":"b"}\n{"t":"07:00:02.1","msg":"c"}', '[2026-03-01T10:00:00Z] a\n[2026-03-01 10:00:01] b\nMar 11 07:00:03 host c']) {
		assert.equal(looksLikeLog(text), true, text);
	}
	for (const text of ['', '# Opening hours\n\nWe open at 09:00:00 and close at 17:00:00.\n', 'MIT License\n\nCopyright', '- 2026-03-01 first release\n- 2026-03-02 fixes\n- 2026-03-03 more', log.split('\n')[0]!]) {
		assert.equal(looksLikeLog(text), false, text);
	}
	const read: string[] = [];
	const files = await pickLogFiles(['src/a.js', 'config/a.json', 'deploy/compose.out', 'var/stdout.3', 'captured/belt-2', 'LICENSE', 'gone.txt'], async file => {
		read.push(file);
		if (file === 'gone.txt') { throw new Error('missing'); }
		return file === 'LICENSE' ? 'MIT License' : log;
	});
	assert.deepEqual(files, ['deploy/compose.out', 'var/stdout.3', 'captured/belt-2']);
	assert.deepEqual(read, ['deploy/compose.out', 'var/stdout.3', 'captured/belt-2', 'LICENSE', 'gone.txt']);
});

test('names the log files for a timeout and asks once when none was opened', async () => {
	const files = await pickLogFiles(['src/sync.js', 'logs/sync.log', 'var/app.log.1', 'log/out.txt', 'src/log/format.js', 'docs/logs/readme.md'], async () => '# Notes');
	const checks = new FixChecks('The sync times out');
	assert.match(checks.startNote(files)!, /- logs\/sync\.log\n- var\/app\.log\.1\n- log\/out\.txt\nThey show/);
	checks.noteTool({ path: 'src/sync.js' }, 'src/sync.js:1 code');
	assert.equal(checks.finishNudge([], []), undefined);
	assert.match(checks.finishNudge(['src/sync.js'], [])!, /did not open the log files[^]*logs\/sync\.log/);
	assert.equal(checks.finishNudge(['src/sync.js'], []), undefined);
	for (const [input, output] of [[{ files: [{ path: 'logs/sync.log' }] }, ''], [{ command: 'tail -n 50 logs/*' }, ''], [{ query: 'timed out' }, 'logs/sync.log:4: timed out']] as const) {
		const opened = new FixChecks('The sync times out');
		opened.startNote(files);
		opened.noteTool(input, output);
		assert.equal(opened.finishNudge(['src/sync.js'], []), undefined);
	}
	assert.equal(new FixChecks('The sync times out').startNote([]), undefined);
	assert.equal(new FixChecks('The total is wrong').startNote(files), undefined);
});

test('asks once for the cases next to a reported bug, only when logic changed', () => {
	const logic = [{ path: 'src/a.js', before: 'return list[0];', after: 'return list.length > 1 ? list[1] : list[0];' }];
	const words = [{ path: 'src/a.js', before: "const title = 'Welcom';", after: "const title = 'Welcome';" }];
	const nudge = (prompt: string, files: string[], edits: typeof logic) => new FixChecks(prompt).finishNudge(files, edits);
	const checks = new FixChecks('next() returns the wrong item, please fix it');
	assert.equal(checks.finishNudge(['src/a.js'], logic), NEARBY_CASES);
	assert.equal(checks.finishNudge(['src/a.js'], logic), undefined);
	assert.match(NEARBY_CASES, /the exact call from the request[\s\S]*same place as the item[\s\S]*its own value/);
	assert.equal(nudge('Fix it', ['src/a.js'], []), NEARBY_CASES);
	assert.equal(nudge('Fix the typo in the title', ['src/a.js'], words), undefined);
	assert.equal(nudge('Fix the colour', ['src/a.css'], []), undefined);
	assert.equal(nudge('Fix the test', ['test/a.test.js'], logic.map(item => ({ ...item, path: 'test/a.test.js' }))), undefined);
	assert.equal(nudge('Rename next to following', ['src/a.js'], logic), undefined);
	assert.equal(nudge('The sync times out, fix it', ['src/a.js'], logic), undefined);
});

test('does not ask for nearby cases after a small fix whose tests passed', () => {
	const line = (path: string, lines: number) => ({ path, before: 'return list[0];', after: Array.from({ length: lines }, (_, index) => `if (list[${index + 1}]) { return list[${index}]; }`).join('\n') });
	const nudge = (edits: Array<ReturnType<typeof line>>, passed: boolean) => new FixChecks('The order is wrong, fix it').finishNudge(edits.map(edit => edit.path), edits, passed);
	assert.equal(nudge([line('src/a.js', 2)], true), undefined);
	assert.equal(nudge([line('src/a.js', 2), line('test/a.test.js', 20)], true), undefined, 'a new test does not make the fix large');
	assert.equal(nudge([line('src/a.js', 2)], false), NEARBY_CASES, 'tests did not pass');
	assert.equal(nudge([line('src/a.js', 4)], true), NEARBY_CASES, 'more lines');
	assert.equal(nudge([line('src/a.js', 1), line('src/b.js', 1)], true), NEARBY_CASES, 'two files');
	assert.equal(nudge([{ path: 'src/a.js', before: 'a[0]\nb\nc\nd\ne', after: 'a[1]' }], true), NEARBY_CASES, 'many removed lines');
});

test('finds log files on disk, last written first, and leaves out installed folders', async () => {
	const root = await mkdtemp(path.join(tmpdir(), 'logs-'));
	try {
		for (const [index, file] of ['logs/old.log', 'var/new.log', 'node_modules/x/npm.log', 'src/a.js'].entries()) {
			await mkdir(path.dirname(path.join(root, file)), { recursive: true });
			await writeFile(path.join(root, file), 'x');
			await utimes(path.join(root, file), 1000 + index, 1000 + index);
		}
		assert.deepEqual(await findLogFiles(root), ['var/new.log', 'logs/old.log']);
		await mkdir(path.join(root, 'deploy'));
		await writeFile(path.join(root, 'deploy/compose.out'), '05:28:01 up\n05:28:02 slow\n05:28:05 timed out\n');
		await writeFile(path.join(root, 'deploy/notes.txt'), 'Deploy on Friday.\n');
		assert.deepEqual(await findLogFiles(root), ['deploy/compose.out', 'var/new.log', 'logs/old.log']);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test('a run about a timeout gets the log files at the start and one question at the end', async () => {
	const run = async (userMessage: string, readsLog: boolean, guards = {}) => {
		const host = new MemoryHost('/work');
		host.files.set('/work/src/sync.js', 'export const limit = 5;\n');
		host.files.set('/work/logs/sync.log', '10:00 page 1\n10:01 timed out\n');
		const call = (name: string, input: object) => ({ toolCalls: [{ id: `${name}${Math.random()}`, name, input }] });
		const finish = call('finish', { summary: 'done', files: ['src/sync.js'] });
		const result = await runAgent({
			profile: { id: 'teenva-ai', vision: false, maxInputTokens: 128_000, maxOutputTokens: 16_000 }, host, mode: 'agent', userMessage, harnessTools: true, maxTurns: 10,
			backoff: async () => {}, approve: async () => true, guards: { review: false, requirements: false, verify: false, readBeforeEdit: false, referencesBeforeChange: false, ...guards },
			model: scriptModel([...(readsLog ? [call('read_files', { files: [{ path: 'logs/sync.log' }] })] : []), call('edit', { path: 'src/sync.js', old: '= 5', new: '= 5 > 4 ? 6 : 5' }), finish, finish]),
		});
		const refused = result.messages.filter(message => message.role === 'tool' && message.content.startsWith('finish refused')).map(message => message.content);
		return { first: result.messages.find(message => message.role === 'user')!.content, refused, stop: result.stopReason };
	};
	const skipped = await run('The sync times out', false);
	assert.match(skipped.first, /- logs\/sync\.log/);
	assert.deepEqual([skipped.refused.length, skipped.stop], [1, 'finish']);
	assert.match(skipped.refused[0]!, /did not open the log files/);
	assert.equal((await run('The sync times out', true)).refused.length, 0);
	assert.match((await run('The limit is wrong, please fix it', false)).refused.join(), /a case next to it wrong/);
	const off = await run('The sync times out', false, { workHabits: false });
	assert.deepEqual([off.first, off.refused.length], ['The sync times out', 0]);
});

test('a check that was refused never ran, so it is not a failed check', () => {
	const tracker = new VerificationTracker({ workspaceRoot: '/repo' });
	tracker.afterTool('edit', { path: 'src/a.ts', old: 'a', new: 'b' }, 'Edited', false);
	tracker.afterTool('run_terminal', { command: 'npm test' }, 'run_terminal was not approved', true);
	assert.equal(tracker.takeFirstFailure(), false);
	tracker.afterTool('run_terminal', { command: 'npm test' }, '$ npm test\nexit 1\nError: permission denied', true);
	assert.equal(tracker.takeFirstFailure(), true);
});

test('a script that was made for one check and removed again is not a change', () => {
	const remove: Array<(tracker: VerificationTracker) => void> = [
		tracker => tracker.afterTool('delete_file', { path: 'edge.mjs' }, 'deleted', false),
		tracker => tracker.afterTool('run_terminal', { command: "rm -f edge.mjs && npm test" }, 'ok', false),
	];
	for (const drop of remove) {
		const tracker = new VerificationTracker({ workspaceRoot: '/repo' });
		tracker.afterTool('edit', { path: 'src/a.ts', old: 'const a = 1;', new: 'const a = 2;' }, 'ok', false);
		const lines = tracker.changedLines;
		tracker.afterTool('edit', { path: 'edge.mjs', old: '', new: 'one\ntwo\nthree\n' }, 'ok', false);
		tracker.afterTool('run_terminal', { command: 'npm test' }, 'ok', false);
		assert.equal(tracker.changedFiles.length, 2);
		drop(tracker);
		assert.deepEqual(tracker.changedFiles.map(file => path.basename(file)), ['a.ts']);
		assert.equal(tracker.changedLines, lines);
		assert.equal(tracker.status.uncheckedEdits, false);
	}
	const existing = new VerificationTracker({ workspaceRoot: '/repo' });
	existing.afterTool('delete_file', { path: 'src/old.ts' }, 'deleted', false);
	assert.equal(existing.changedFiles.length, 1, 'removing a file of the project is a change');
});

test('test files do not make a change large enough for a review', async () => {
	const ask = (changedPaths: string[]) => new FinishGuard().review({ changedFiles: changedPaths.length, changedLines: 10, changedPaths });
	assert.equal(await ask(['src/a.ts', 'test/a.test.ts', 'test/b.test.ts', 'test/c.test.ts']), undefined);
	assert.match(await ask(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts']) ?? '', /review/);
});
