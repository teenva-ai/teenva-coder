/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const state = {
	trimPrompt: undefined as boolean | undefined,
};

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const overrides = {
		...actual,
		workspace: {
			workspaceFolders: [{ uri: { fsPath: '/home/dev/app' } }],
			getConfiguration: () => ({
				get: (key: string) => {
					if (key === 'teenva.agent.trimPrompt') {
						return state.trimPrompt;
					}
					if (key === 'teenva.agent.codingPolicies.enabled') {
						return true;
					}
					return undefined;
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

const bigMap = [
	'Workspace layout (full scan). Noise directories, binaries, and ignore rules are omitted.',
	'Scanned 900 files across 80 folders.',
	'',
	'Tree:',
	...Array.from({ length: 200 }, (_, index) => `├── folder${index}/ — folder (4 files)`),
	'',
	'Architecture:',
	'- src/ — source (500 files)',
	'',
	'README (first screen):',
	...Array.from({ length: 40 }, (_, index) => `readme line ${index} with plenty of words to take up room in the prompt`),
].join('\n');

const bigRules = [
	`Source: .cursor/rules/style.md\n\nUse tabs.\n${'Prefer small functions. '.repeat(120)}\nNever use git commands.`,
	`Source: .cursor/rules/db.md\n\nUse the repository layer.\n${'Migrations are reviewed. '.repeat(120)}\nDo not write raw SQL.`,
];

vi.mock('./workspaceContext', () => ({
	loadTeenvaWorkspaceContext: async () => ({ repoMap: bigMap, rules: bigRules, skills: [], globRules: [] }),
}));

import { formatCodingContext, teenvaCodingAgentContextText, trimCodingContextForTurn } from './codingAgentContextPrompt';

beforeEach(() => {
	state.trimPrompt = undefined;
	delete process.env.TEENVA_PROMPT_TRIM;
});

afterEach(() => {
	delete process.env.TEENVA_PROMPT_TRIM;
});

const context = { rules: bigRules, repoMap: bigMap, skillCatalog: '', memories: undefined };

test('a small task gets the compact context and a large one the full context', () => {
	const small = trimCodingContextForTurn(context, { query: 'fix the typo in src/a.ts', historyLength: 0 }, undefined);
	expect(small.repoMap!.length).toBeLessThan(bigMap.length * 0.5);
	expect(small.rules.join('').length).toBeLessThan(bigRules.join('').length * 0.5);
	const large = trimCodingContextForTurn(context, { query: 'implement a new billing module', historyLength: 0 }, undefined);
	expect(large).toBe(context);
});

test('no turn info, plan mode and an unclear message all keep the full context', () => {
	expect(trimCodingContextForTurn(context, undefined, undefined)).toBe(context);
	expect(trimCodingContextForTurn(context, { query: 'fix the typo in src/a.ts' }, 'plan')).toBe(context);
	expect(trimCodingContextForTurn(context, { query: 'hello' }, undefined)).toBe(context);
});

test('the setting and the env switch turn the trim off', () => {
	state.trimPrompt = false;
	expect(trimCodingContextForTurn(context, { query: 'fix the typo in src/a.ts' }, undefined)).toBe(context);
	state.trimPrompt = undefined;
	process.env.TEENVA_PROMPT_TRIM = '0';
	expect(trimCodingContextForTurn(context, { query: 'fix the typo in src/a.ts' }, undefined)).toBe(context);
});

test('a session stays on the same compact text for small follow-ups, then goes full for good', () => {
	const key = 'session-trim-1';
	const one = trimCodingContextForTurn(context, { query: 'fix the typo in src/a.ts', sessionKey: key }, undefined);
	const two = trimCodingContextForTurn(context, { query: 'also fix src/b.ts', sessionKey: key, historyLength: 1 }, undefined);
	expect(two).toEqual(one);
	expect(trimCodingContextForTurn(context, { query: 'implement a new module', sessionKey: key, historyLength: 2 }, undefined)).toBe(context);
	expect(trimCodingContextForTurn(context, { query: 'fix the typo in src/a.ts', sessionKey: key, historyLength: 3 }, undefined)).toBe(context);
});

test('the editor context text keeps the boundary and the working style first when trimmed', async () => {
	const full = await teenvaCodingAgentContextText('/home/dev/app', undefined);
	const small = await teenvaCodingAgentContextText('/home/dev/app', undefined, { query: 'fix the typo in src/a.ts', historyLength: 0, sessionKey: 'session-trim-2' });
	expect(small.length).toBeLessThan(full.length * 0.6);
	expect(small.startsWith('# Workspace boundary')).toBe(true);
	expect(small).toContain('# Working style');
	expect(small).toContain('Never use git commands.');
	expect(small).toContain('Do not write raw SQL.');
	// The text before the trimmed blocks is identical, so the cached prefix is reused.
	const prefix = full.slice(0, full.indexOf('# Rules'));
	expect(small.startsWith(prefix)).toBe(true);
	// The same inputs give the same text on the next round of the turn.
	const again = await teenvaCodingAgentContextText('/home/dev/app', undefined, { query: 'fix the typo in src/a.ts', historyLength: 0, sessionKey: 'session-trim-2' });
	expect(again).toBe(small);
});

test('the priority block is always sent, once, and before the rules', () => {
	const withRules = formatCodingContext({ rules: ['Source: a.md\n\nUse tabs.'], skillCatalog: '' });
	expect(withRules.split('# Priority')).toHaveLength(2);
	expect(withRules.indexOf('# Priority')).toBeLessThan(withRules.indexOf('# Rules'));
	expect(withRules).not.toContain('When two rules disagree');
	const withoutRules = formatCodingContext({ rules: [], skillCatalog: '' });
	expect(withoutRules).toContain('# Priority\n\nWhen instructions disagree');
	expect(withoutRules).not.toContain('# Rules');
	expect(withoutRules).not.toContain('# Skills');
});

test('debug mode keeps its contract after the trim', async () => {
	const text = await teenvaCodingAgentContextText('/home/dev/app', 'debug', { query: 'fix the crash in src/a.ts', sessionKey: 'session-trim-3' });
	expect(text).toMatch(/TEENVA_DEBUG/);
});

test('ask and plan keep their read-only contracts after the trim', async () => {
	const ask = await teenvaCodingAgentContextText('/home/dev/app', 'Ask', { query: 'how does the loader work', sessionKey: 'session-trim-ask' });
	expect(ask).toContain('# Ask mode');
	expect(ask).toContain('Never edit files');
	const plan = await teenvaCodingAgentContextText('/home/dev/app', 'Plan', { query: 'plan the loader change', sessionKey: 'session-trim-plan' });
	expect(plan).toContain('# Plan mode');
	expect(plan).toContain('Wait for the user to approve');
});

test('formatCodingContext is unchanged by the trim feature', () => {
	const text = formatCodingContext({ boundary: '# Workspace boundary\n\nx', rules: ['r'], skillCatalog: '' });
	expect(text.startsWith('# Workspace boundary')).toBe(true);
	expect(text).toContain('# Rules');
});
