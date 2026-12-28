/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({ sideEffects: true, home: '' }));

vi.mock('node:os', async importOriginal => {
	const actual = await importOriginal<typeof import('node:os')>();
	const { mkdtempSync } = await import('node:fs');
	const nodePath = await import('node:path');
	const home = mkdtempSync(nodePath.join(actual.tmpdir(), 'ckpt-home-'));
	state.home = home;
	return { ...actual, default: { ...actual, homedir: () => home }, homedir: () => home };
});

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const fsp = await import('node:fs/promises');
	const overrides = {
		...actual,
		Uri: { file: (value: string) => ({ fsPath: value }) },
		workspace: {
			fs: {
				writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => fsp.writeFile(uri.fsPath, bytes),
				delete: async (uri: { fsPath: string }) => fsp.rm(uri.fsPath, { force: true }),
			},
			getConfiguration: () => ({
				get: (key: string) => key === 'teenva.agent.guards.checkpointSideEffects' ? state.sideEffects : undefined,
			}),
		},
	} as Record<string, unknown>;
	return new Proxy(overrides, { has: () => true, get: (target, key) => target[key as string] });
});

import { beginCheckpoint, checkpointTerminalRuns, persistCheckpoint, recordTerminalRun, restoreCheckpoint, restoreCheckpointReport } from './checkpointLedger';

let root = '';

beforeEach(async () => {
	state.sideEffects = true;
	root = await mkdtemp(path.join(tmpdir(), 'ckpt-root-'));
});

afterAll(async () => {
	await rm(state.home, { recursive: true, force: true });
});

async function checkpointOf(name: string, before: string | null): Promise<string> {
	const file = path.join(root, name);
	if (before !== null) {
		await writeFile(file, before);
	}
	const begun = beginCheckpoint(root, undefined);
	begun.files.set(file, before);
	await persistCheckpoint(begun.id);
	return begun.id;
}

test('restoring warns about install and migration commands that were not reverted', async () => {
	const id = await checkpointOf('a.ts', 'before');
	await writeFile(path.join(root, 'a.ts'), 'after');
	recordTerminalRun(id, { command: 'npm install left-pad', cwd: root });
	recordTerminalRun(id, { command: 'ls -la', cwd: root });
	recordTerminalRun(id, { command: 'python manage.py migrate', cwd: path.join(root, 'api') });

	const report = await restoreCheckpointReport(id);
	expect(report?.restored).toBe(1);
	expect(await readFile(path.join(root, 'a.ts'), 'utf8')).toBe('before');
	expect(report?.warning).toMatch(/^Restored 1 file\. These terminal commands ran after the checkpoint and were NOT reverted:/);
	expect(report?.warning).toContain('npm install left-pad (package change, in .)');
	expect(report?.warning).toContain('python manage.py migrate (migration, in api)');
	expect(report?.warning).not.toContain('ls -la');
});

test('lists files created after the checkpoint and leaves them in place', async () => {
	const id = await checkpointOf('a.ts', 'before');
	await writeFile(path.join(root, 'generated.ts'), 'made by a generator');
	await mkdir(path.join(root, 'node_modules/x'), { recursive: true });
	await writeFile(path.join(root, 'node_modules/x/i.js'), 'x');
	const report = await restoreCheckpointReport(id);
	expect(report?.warning).toContain('- generated.ts');
	expect(report?.warning).not.toContain('node_modules');
	expect(await readFile(path.join(root, 'generated.ts'), 'utf8')).toBe('made by a generator');
});

test('a plain restore with only read commands has no warning', async () => {
	const id = await checkpointOf('a.ts', 'before');
	recordTerminalRun(id, { command: 'npm test' });
	const report = await restoreCheckpointReport(id);
	expect(report).toEqual({ restored: 1, warning: undefined });
});

test('the setting turns the warning off and the count API is unchanged', async () => {
	const id = await checkpointOf('a.ts', 'before');
	recordTerminalRun(id, { command: 'npm install x' });
	state.sideEffects = false;
	expect(await restoreCheckpoint(id)).toBe(1);
	expect((await restoreCheckpointReport(id))?.warning).toBeUndefined();
});

test('a created file is deleted on restore, other new files are never deleted', async () => {
	const id = await checkpointOf('new.ts', null);
	await writeFile(path.join(root, 'new.ts'), 'created by the agent');
	await writeFile(path.join(root, 'other.ts'), 'not in the snapshot');
	const report = await restoreCheckpointReport(id);
	await expect(readFile(path.join(root, 'new.ts'), 'utf8')).rejects.toThrow();
	expect(await readFile(path.join(root, 'other.ts'), 'utf8')).toBe('not in the snapshot');
	expect(report?.warning).toContain('- other.ts');
});

test('the recorded commands survive a reload of the checkpoint from disk', async () => {
	const id = await checkpointOf('a.ts', 'before');
	recordTerminalRun(id, { command: 'pip install requests', cwd: root });
	expect(checkpointTerminalRuns(id)).toHaveLength(1);
	// The manifest is rewritten on a queue. Waiting for the queue to drain is enough.
	await persistCheckpoint(id);
	const manifest = JSON.parse(await readFile(path.join(state.home, '.teenvacoder', 'checkpoints', id, 'manifest.json'), 'utf8'));
	expect(manifest.runs).toEqual([{ command: 'pip install requests', cwd: root }]);
	expect(typeof manifest.createdAt).toBe('number');
});

test('a command with no checkpoint, or an unknown one, is ignored', () => {
	recordTerminalRun(undefined, { command: 'npm install x' });
	recordTerminalRun('teenva-unknown', { command: 'npm install x' });
	expect(checkpointTerminalRuns('teenva-unknown')).toEqual([]);
});
