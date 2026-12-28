import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { debugMarkers, leftoverDebugFile } from '../src/debug-markers.ts';
import { DiskHost } from '../src/disk-host.ts';
import { MemoryHost } from '../src/memory-host.ts';
import { npxTscBlockReason } from '../src/npx-tsc.ts';
import { missingNamesNote, namesThatShouldExist } from '../src/missing-names.ts';
import { refusedText, rememberRefusals } from '../src/refusals.ts';
import { runAgent } from '../src/runtime.ts';
import type { AgentModel, Message } from '../src/types.ts';

/** Faults found by using the CLI on real tasks. See docs/coder-new/cli-test-cases.md. */

const PROFILE = { id: 'teenva-ai', vision: false, maxInputTokens: 49_000, maxOutputTokens: 16_000 };

function script(steps: Awaited<ReturnType<AgentModel['complete']>>[]): AgentModel & { seen: string } {
	let index = 0;
	return { seen: '', async complete(request) { this.seen = request.messages.map(message => message.content).join('\n'); return steps[Math.min(index++, steps.length - 1)]!; } };
}

test('Debug mode only asks to remove logs that this conversation added', () => {
	const readme = { path: '/r/README.md', content: 'finish refuses `TEENVA_DEBUG`' };
	const code = (content: string) => ({ path: '/r/a.ts', content });
	const start = debugMarkers([readme, code('run();')]);
	assert.equal(leftoverDebugFile([readme, code('run();')], start, []), undefined);
	assert.equal(leftoverDebugFile([readme, code('log("TEENVA_DEBUG");')], start, []), '/r/a.ts');
	// The log came from an earlier message of the same chat, so it was already there when this run started.
	const earlier: Message[] = [{ role: 'assistant', content: '', toolCalls: [{ id: 'e', name: 'edit', input: { path: 'a.ts', old: '', new: 'log("TEENVA_DEBUG");' } }] }];
	const now = [readme, code('log("TEENVA_DEBUG");')];
	assert.equal(leftoverDebugFile(now, debugMarkers(now), earlier), '/r/a.ts');
	assert.equal(leftoverDebugFile(now, debugMarkers(now), []), undefined);
});

test('a refused delete is not asked again in another way', async () => {
	const asked: string[] = [];
	const approve = rememberRefusals(async action => { asked.push(action); return false; });
	for (const action of ['run ls -la', 'run rm -rf old && ls', 'delete old/a/task.json', 'run git rm -r old', 'run rm -rf ./old/', 'run ls -la']) {
		assert.equal(await approve(action), false);
	}
	assert.deepEqual(asked, ['run ls -la', 'run rm -rf old && ls']);
	await approve('delete other/b.ts');
	await approve('run npm run build');
	assert.equal(asked.length, 4, 'something else is still asked');
	assert.ok(refusedText('create_pull_request', true).length < 300);
	assert.match(refusedText('run_terminal', true), /not approved: the user said no/);
});

test('what the user allows can be asked for again', async () => {
	let asked = 0;
	const approve = rememberRefusals(async () => { asked++; return true; });
	await approve('run rm a.txt');
	await approve('run rm a.txt');
	assert.equal(asked, 2);
});

test('git tools say that they do not know instead of showing an empty result', async () => {
	for (const name of ['git_status', 'diff_stat']) {
		const host = new MemoryHost('/repo-nogit');
		host.argvResults = [{ exitCode: 1, output: '' }, { exitCode: 1, output: '' }];
		const model = script([{ text: '', toolCalls: [{ id: 'g', name, input: {} }] }, { text: 'ok' }]);
		await runAgent({ host, model, profile: PROFILE, mode: 'plan', userMessage: 'look', backoff: async () => { } });
		assert.match(model.seen, /not known whether there are changes/, name);
		assert.doesNotMatch(model.seen, /Working tree/);
	}
});

test('finds the names in a request that should already exist', () => {
	assert.deepEqual(namesThatShouldExist('parseCronLine in schedule.ts gets sundays wrong, fix it'), ['parseCronLine']);
	assert.deepEqual(namesThatShouldExist('fix `retry` and load_user(), they are broken'), ['retry', 'load_user']);
	for (const other of [
		'add a function parseCronLine', 'what does parseCronLine do?', 'rename fooBar to barBaz, it is wrong', 'fix the crash by adding a maxRetries option',
		'fix this: TypeError in src/myFile.ts', 'npm test is failing, can you fix it', 'fix https://example.test/someThing', 'fix session_store.ts', 'fix ERR_MODULE_NOT_FOUND',
	]) {
		assert.deepEqual(namesThatShouldExist(other), [], other);
	}
});

test('says so only when the whole project was searched', async () => {
	const ask = (answer: string) => missingNamesNote('fix parseCronLine', async () => answer);
	assert.match(await ask('No matches.') ?? '', /`parseCronLine` is not in any file/);
	assert.equal(await ask('src/a.ts:1: parseCronLine'), undefined);
	assert.match(await ask('No matches.\nNot searched: 2 file(s) over 2 MB.') ?? '', /is not in any file/);
	assert.equal(await ask('No matches.\nSearch stopped after 5000 files, so later files were not searched.'), undefined);
	assert.equal(await missingNamesNote('fix parseCronLine', async () => { throw new Error('no'); }), undefined);
});

test('the search index of the agent itself does not hide that a name is missing', async () => {
	const root = await mkdtemp(path.join(tmpdir(), 'teenva-missing-'));
	try {
		await mkdir(path.join(root, '.teenva', 'index'), { recursive: true });
		await writeFile(path.join(root, 'schedule.ts'), 'export const parseSchedule = 1;');
		await writeFile(path.join(root, '.teenva', 'index', 'retrieval.jsonl'), '{"query":"parseCronLine"}\n');
		await writeFile(path.join(root, '.teenva', 'index', 'code.sqlite'), Buffer.alloc(2_100_000));
		const host = new DiskHost(root);
		assert.equal(await host.search({ query: 'parseCronLine' }), 'No matches.');
		assert.match(await missingNamesNote('parseCronLine is wrong, fix it', query => host.search({ query })) ?? '', /is not in any file/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test('the note reaches the model in Agent mode', async () => {
	const host = new MemoryHost('/repo-missing');
	host.files.set('/repo-missing/schedule.ts', 'export const parseSchedule = 1;');
	const model = script([{ text: 'It does not exist.' }]);
	await runAgent({ host, model, profile: PROFILE, mode: 'agent', userMessage: 'parseCronLine gets sundays wrong, fix it', backoff: async () => { } });
	assert.match(model.seen, /is not in any file of this project/);
	const known = script([{ text: 'ok' }]);
	await runAgent({ host, model: known, profile: PROFILE, mode: 'agent', userMessage: 'parseSchedule is wrong, fix it', backoff: async () => { } });
	assert.doesNotMatch(known.seen, /is not in any file of this project/);
});

test('npx tsc is stopped only when TypeScript is not installed', async () => {
	const block = (command: string, installed: string[] = [], cwd = '/w/app') => npxTscBlockReason(command, cwd, async file => installed.includes(file));
	const inApp = '/w/app/node_modules/.bin/tsc';
	for (const command of ['npx tsc --noEmit', 'npx --yes tsc --noEmit 2>&1 | head', 'ls && npx tsc', 'npx tsc@5 -v', 'bash -c "npx tsc --noEmit"', 'CI=1 npx tsc', 'npm exec -- tsc', 'git diff; bunx tsc']) {
		assert.match(await block(command) ?? '', /TypeScript is not installed/, command);
		assert.equal(await block(command, [inApp]), undefined, command);
	}
	for (const command of ['npx --no-install tsc', 'npx --no tsc', 'npx -p typescript tsc', 'npx --package=typescript tsc', 'npx tsc-watch', 'npx vitest run', 'tsc --noEmit', 'grep -rn "npx tsc" .', 'npm run typecheck']) {
		assert.equal(await block(command), undefined, command);
	}
	assert.equal(await block('npx tsc', ['/w/node_modules/.bin/tsc']), undefined, 'installed in a folder above');
	assert.equal(await block('cd web && npx tsc', ['/w/app/web/node_modules/.bin/tsc']), undefined);
	assert.equal(await block('cd $DIR && npx tsc'), undefined, 'unknown folder');
});

test('the agent does not run npx tsc without TypeScript, and nobody is asked', async () => {
	const go = async (installed: boolean) => {
		const host = new MemoryHost('/repo-npx');
		if (installed) {
			host.files.set('/repo-npx/node_modules/.bin/tsc', '');
		}
		const ran: string[] = [];
		host.runCommand = async command => { ran.push(command); return { exitCode: 0, output: '' }; };
		let asked = 0;
		const model = script([{ text: '', toolCalls: [{ id: 't', name: 'run_terminal', input: { command: 'npx tsc --noEmit' } }] }, { text: 'ok' }]);
		await runAgent({ host, model, profile: PROFILE, mode: 'agent', harnessTools: true, userMessage: 'check the types', approve: async () => { asked++; return true; }, backoff: async () => { } });
		return { ran, asked, seen: model.seen };
	};
	const without = await go(false);
	assert.deepEqual([without.ran, without.asked], [[], 0]);
	assert.match(without.seen, /TypeScript is not installed in this project/);
	const withIt = await go(true);
	assert.deepEqual([withIt.ran, withIt.asked], [['npx tsc --noEmit'], 0]);
});
