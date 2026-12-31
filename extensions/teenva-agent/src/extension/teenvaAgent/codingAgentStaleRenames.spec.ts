/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const state = {
	loop: true,
	staleRenames: true,
	finishChecks: true,
	root: '/nonexistent',
	dirty: new Map<string, string>(),
};

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	class FileSystemError extends Error {
		code = 'FileNotFound';
	}
	const overrides = {
		...actual,
		FileSystemError,
		Uri: { parse: (value: string) => ({ toString: () => value, fsPath: value, path: value }), file: (value: string) => ({ toString: () => value, fsPath: value, path: value }) },
		workspace: {
			get workspaceFolders() {
				return [{ uri: { fsPath: state.root } }];
			},
			get textDocuments() {
				return [...state.dirty].map(([file, text]) => ({ isDirty: true, uri: { scheme: 'file', fsPath: file }, getText: () => text }));
			},
			fs: {
				readFile: async () => new TextEncoder().encode('const x = 1;\n'),
				stat: async () => ({}),
			},
			getConfiguration: () => ({
				get: (key: string) => {
					switch (key) {
						case 'teenva.agent.codingPolicies.enabled': return state.loop;
						case 'teenva.agent.guards.staleRenames': return state.staleRenames;
						case 'teenva.agent.guards.finishChecks': return state.finishChecks;
						default: return undefined;
					}
				},
			}),
		},
		commands: { registerCommand: () => ({ dispose() { } }) },
	} as Record<string, unknown>;
	return new Proxy(overrides, {
		has: () => true,
		get: (target, key) => target[key as string],
	});
});

import { resetPublishedLedgers } from '../../../../../teenva-agent/src/rename-check.ts';
import { VerificationTracker } from '../../../../../teenva-agent/src/verification.ts';
import { resetFinishGateLedger, taskCompleteGate, type TaskCompleteGateInput } from './codingAgentFinishGate';
import { codingAgentGuardOptions } from './codingAgentGuardSettings';

const PROMPT = 'Rename openDatabase to openStore everywhere in src';

let dir = '';

function file(name: string): { uri: string; path: string } {
	const full = path.join(dir, name);
	return { uri: `file://${full}`, path: full };
}

function input(extra: Partial<TaskCompleteGateInput> = {}): TaskCompleteGateInput {
	return { requestSeen: true, modeName: 'Agent', prompt: PROMPT, requestId: 'r1', touchedFiles: [file('src/db.ts'), file('src/boot.ts')], diagnostics: [], summary: 'Renamed.', assistantTexts: ['working'], ...extra };
}

/** What the loop does for a rename of a declaration plus one caller: its tracker sees the successful edits. */
function renameEdits(): VerificationTracker {
	const tracker = new VerificationTracker(codingAgentGuardOptions());
	tracker.afterTool('copilot_replaceString', { filePath: file('src/db.ts').path, oldString: 'export function openDatabase() {', newString: 'export function openStore() {' }, 'ok', false);
	tracker.afterTool('copilot_replaceString', { filePath: file('src/boot.ts').path, oldString: 'return openDatabase();', newString: 'return openStore();' }, 'ok', false);
	return tracker;
}

beforeEach(async () => {
	state.loop = true;
	state.staleRenames = true;
	// The requirements and review nudges are covered by codingAgentGuards.spec.ts. Here only the rename check is under test.
	state.finishChecks = false;
	state.dirty = new Map();
	dir = await mkdtemp(path.join(tmpdir(), 'stale-renames-'));
	state.root = dir;
	await mkdir(path.join(dir, 'src'), { recursive: true });
	await writeFile(path.join(dir, 'src/db.ts'), 'export function openStore() { return 1; }\n');
	await writeFile(path.join(dir, 'src/boot.ts'), "import { openStore } from './db';\nexport const boot = () => openStore();\n");
	await writeFile(path.join(dir, 'src/legacy.ts'), "import { openDatabase } from './db';\nexport const legacy = openDatabase();\n");
	resetFinishGateLedger();
	resetPublishedLedgers();
});

afterEach(async () => {
	vi.restoreAllMocks();
	await rm(dir, { recursive: true, force: true });
});

test('the guard options publish the loop edits and carry the switch', () => {
	expect(codingAgentGuardOptions()).toMatchObject({ staleRenames: true, publishRenames: true });
	state.staleRenames = false;
	expect(codingAgentGuardOptions().staleRenames).toBe(false);
});

test('refuses task_complete once with the files that still use the old name, then lets it through with a note', async () => {
	renameEdits();
	const first = await taskCompleteGate(input());
	expect(first.refusal).toMatch(/^task_complete blocked once: /);
	expect(first.refusal).toContain('`openDatabase` (renamed to `openStore`)');
	expect(first.refusal).toContain('src/legacy.ts:1');
	expect(first.refusal).toContain('src/legacy.ts:2');
	expect(first.refusal).not.toContain('src/boot.ts');
	expect(first.refusal).toContain('kept on purpose');

	const second = await taskCompleteGate(input());
	expect(second.refusal).toBeUndefined();
	expect(second.unreachable.join('\n')).toMatch(/rename check:.*src\/legacy\.ts:1/);
});

test('refuses once for a line that can still build the old name', async () => {
	renameEdits();
	await writeFile(path.join(dir, 'src/legacy.ts'), "import * as db from './db';\nexport const open = (what: string) => db[`open${what}`]();\n");
	expect((await taskCompleteGate(input())).refusal).toContain('src/legacy.ts:2');
	expect(await taskCompleteGate(input())).toEqual({ unreachable: [] });
});

test('finishes at once when the model updated every use', async () => {
	renameEdits();
	await writeFile(path.join(dir, 'src/legacy.ts'), "import { openStore } from './db';\nexport const legacy = openStore();\n");
	const decision = await taskCompleteGate(input());
	expect(decision).toEqual({ unreachable: [] });
});

test('an acknowledgement in the summary or in earlier text clears the rename without a scan', async () => {
	renameEdits();
	const decision = await taskCompleteGate(input({ summary: 'Renamed. openDatabase is kept on purpose in legacy.ts for the old plugin API.' }));
	expect(decision).toEqual({ unreachable: [] });
});

test('uses the unsaved text of an open editor, not the stale disk copy', async () => {
	renameEdits();
	state.dirty.set(path.join(dir, 'src/legacy.ts'), "import { openStore } from './db';\nexport const legacy = openStore();\n");
	expect(await taskCompleteGate(input())).toEqual({ unreachable: [] });
});

test('the setting turns it off, and a turn with no rename reads nothing', async () => {
	renameEdits();
	state.staleRenames = false;
	expect(await taskCompleteGate(input())).toEqual({ unreachable: [] });
	state.staleRenames = true;
	resetFinishGateLedger();
	resetPublishedLedgers();
	const decision = await taskCompleteGate(input({ requestId: 'plain' }));
	expect(decision).toEqual({ unreachable: [] });
});

test('reads renames from a unified diff when the caller has one', async () => {
	const diff = `--- a/src/db.ts\n+++ b/src/db.ts\n@@ -1 +1 @@\n-export function openDatabase() {\n+export function openStore() {\n`;
	const decision = await taskCompleteGate(input({ diff, requestId: 'diff-turn' }));
	expect(decision.refusal).toContain('src/legacy.ts:1');
});

test('without a turn id it can only warn, so it never refuses twice', async () => {
	const diff = `--- a/src/db.ts\n+++ b/src/db.ts\n@@ -1 +1 @@\n-export function openDatabase() {\n+export function openStore() {\n`;
	const decision = await taskCompleteGate({ ...input({ diff }), requestId: undefined, prompt: undefined });
	expect(decision.refusal).toBeUndefined();
	expect(decision.unreachable.join('\n')).toMatch(/rename check/);
});

test('a ledger from another turn that touched other files is not picked up', async () => {
	const tracker = new VerificationTracker(codingAgentGuardOptions());
	tracker.afterTool('copilot_replaceString', { filePath: '/elsewhere/a.ts', oldString: 'export function openDatabase() {', newString: 'export function openStore() {' }, 'ok', false);
	expect(await taskCompleteGate(input())).toEqual({ unreachable: [] });
});
