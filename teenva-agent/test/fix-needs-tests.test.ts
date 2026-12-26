import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryHost } from '../src/memory-host.ts';
import { findProjectChecks, testCommandText } from '../src/project-checks.ts';
import { runAgent } from '../src/runtime.ts';
import type { AgentModel } from '../src/types.ts';
import { VerificationTracker, isVerifyNudge } from '../src/verification.ts';
import { asksForFix } from '../src/work-habits.ts';

const fsOf = (files: Record<string, string>) => ({
	exists: async (name: string) => name in files,
	read: async (name: string) => files[name],
	filesIn: async (folder: string) => Object.keys(files).filter(name => name.startsWith(`${folder}/`)),
});

describe('a fix needs the project tests', () => {
	it('finds the tests of a Python project without a manifest', async () => {
		const command = async (files: Record<string, string>, changed = 'library/fines.py') => testCommandText(await findProjectChecks([changed], fsOf({ [changed]: '', ...files })));
		assert.equal(await command({ 'tests/test_fines.py': 'import unittest' }), 'the related tests with `python3 -m unittest discover -s tests`');
		assert.equal(await command({ 'tests/unit/test_fines.py': 'import pytest' }), 'the related tests with `python3 -m pytest tests`');
		assert.equal(await command({ 'library/test_fines.py': 'import unittest' }), 'the related tests with `python3 -m unittest library/test_fines.py`');
		assert.equal(await command({ 'svc/tests/test_api.py': 'import pytest' }, 'svc/api.py'), 'the related tests with `python3 -m pytest tests` in svc');
		assert.equal(await command({ 'tests/helper.py': '' }), undefined);
		assert.equal((await findProjectChecks(['a.py'], fsOf({ 'a.py': '' }))).hasManifest, false);
		assert.equal((await findProjectChecks(['a.py'], fsOf({ 'a.py': '', 'Makefile': '' }))).test, undefined);
	});

	it('knows a request to fix something', () => {
		for (const text of ['fine_for() in a.py is wrong. Please fix it.', 'importer.py times out for big customers', 'The app crashes on start']) {
			assert.equal(asksForFix(text), true, text);
		}
		for (const text of ['Add a fixture for the date parser', 'Rename a to b', 'Explain this function', 'Set the prefix to x']) {
			assert.equal(asksForFix(text), false, text);
		}
	});

	it('does not accept another check in place of the tests, and asks once', () => {
		const tracker = new VerificationTracker({ readBeforeEdit: false });
		tracker.requiredTests = 'the related tests with `npm test`';
		tracker.afterTool('edit', { path: 'src/a.ts', old: 'a', new: 'b' }, 'ok', false);
		tracker.afterTool('get_errors', { filePaths: ['src/a.ts'] }, 'No errors found.', false);
		const nudge = tracker.stopNudge(true) ?? '';
		assert.match(nudge, /tests have not passed since.*npm test/);
		assert.equal(isVerifyNudge(nudge), true);
		assert.equal(tracker.stopNudge(true), undefined);
	});

	it('is satisfied by passing tests, until the next edit', () => {
		const tracker = new VerificationTracker({ readBeforeEdit: false });
		tracker.requiredTests = 'the related tests with `npm test`';
		tracker.afterTool('edit', { path: 'src/a.ts', old: 'a', new: 'b' }, 'ok', false);
		tracker.afterTool('run_tests', {}, 'Result: PASSED, 0 failed, 3 passed (exit 0)', false);
		assert.equal(tracker.stopNudge(true), undefined);
		tracker.afterTool('edit', { path: 'src/a.ts', old: 'b', new: 'c' }, 'ok', false);
		tracker.afterTool('get_errors', { filePaths: ['src/a.ts'] }, 'No errors found.', false);
		assert.match(tracker.stopNudge(true) ?? '', /tests have not passed since/);
	});

	it('refuses to finish a fix in a plain Python project before its tests ran', async () => {
		const host = new MemoryHost('/repo');
		host.files.set('/repo/library/fines.py', 'x = 1\n');
		host.files.set('/repo/tests/test_fines.py', 'import unittest\n');
		const outputs: string[] = [];
		let turn = 0;
		const model: AgentModel = {
			async complete({ messages }) {
				outputs.push(...messages.filter(message => message.role === 'tool').map(message => message.content));
				turn++;
				if (turn === 1) {
					return { toolCalls: [{ id: 'r', name: 'read_files', input: { files: [{ path: 'library/fines.py' }] } }] };
				}
				if (turn === 2) {
					return { toolCalls: [{ id: 'e', name: 'edit', input: { path: 'library/fines.py', old: 'x = 1', new: 'x = 2' } }] };
				}
				return { toolCalls: [{ id: `f${turn}`, name: 'finish', input: { summary: 'Fixed.' } }] };
			},
		};
		await runAgent({ host, model, mode: 'agent', userMessage: 'x in library/fines.py is wrong, please fix it', maxTurns: 8, harnessTools: true, profile: { id: 'm', vision: false, maxInputTokens: 49_000, maxOutputTokens: 1_000 } } as Parameters<typeof runAgent>[0]);
		assert.ok(outputs.some(text => /finish refused: .*unittest discover -s tests/s.test(text)), outputs.join('\n---\n').slice(0, 2_000));
	});
});
