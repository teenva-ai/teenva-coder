/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { contextUsagePath } from '../../../../../teenva-agent/src/code-index/context-usage.ts';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const state = { root: '' };

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const overrides = {
		...actual,
		workspace: {
			get workspaceFolders() { return [{ uri: { fsPath: state.root } }]; },
			getConfiguration: () => ({ get: (key: string) => (key === 'teenva.agent.codingPolicies.enabled' ? true : undefined) }),
		},
		commands: { registerCommand: () => ({ dispose() { } }), executeCommand: async () => undefined },
	} as Record<string, unknown>;
	return new Proxy(overrides, { has: () => true, get: (target, key) => target[key as string] });
});

import { createCodingAgentTurn } from './codingAgentLoopPolicy';
import { noteRetrievalForTurn } from './contextUsageBridge';


beforeEach(() => {
	state.root = mkdtempSync(path.join(tmpdir(), 'turn-usage-'));
});
afterEach(() => {
	rmSync(state.root, { recursive: true, force: true });
	delete process.env.TEENVA_CONTEXT_USAGE;
});

async function runTurn(): Promise<void> {
	noteRetrievalForTurn(state.root, { queryId: 'local:t', query: 'where is a', hits: [{ path: 'src/a.ts', tokens: 100 }, { path: 'src/b.ts', tokens: 300 }] });
	const turn = createCodingAgentTurn('s-usage', undefined, () => undefined);
	const decision = await turn.decideToolCall({ id: 'c1', name: 'read_file', arguments: JSON.stringify({ filePath: path.join(state.root, 'src/a.ts') }), isEdit: false, isRead: true });
	expect(decision.blockMessage).toBeUndefined();
	await turn.archivePrompt([], 'The answer is in src/a.ts');
}

test('a turn writes the context usage line from a parked retrieval and a later read', async () => {
	await runTurn();
	const row = JSON.parse(readFileSync(contextUsagePath(state.root), 'utf8').trim()) as Record<string, number>;
	expect(row.retrievals).toBe(1);
	expect(row.retrievedFiles).toBe(2);
	expect(row.readShare).toBe(0.5);
	expect(row.citedShare).toBe(0.5);
	expect(row.unusedTokenShare).toBe(0.75);
});

test('TEENVA_CONTEXT_USAGE=0 writes nothing', async () => {
	process.env.TEENVA_CONTEXT_USAGE = '0';
	await runTurn();
	expect(existsSync(contextUsagePath(state.root))).toBe(false);
});
