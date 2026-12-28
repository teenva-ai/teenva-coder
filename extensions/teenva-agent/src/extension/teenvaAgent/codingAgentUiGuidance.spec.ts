/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, test, vi } from 'vitest';

const state = { delegationNote: undefined as boolean | undefined };

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const overrides = {
		...actual,
		workspace: {
			workspaceFolders: [{ uri: { fsPath: '/home/dev/app' } }],
			getConfiguration: () => ({
				get: (key: string) => key === 'teenva.agent.delegationNote' ? state.delegationNote : undefined,
			}),
		},
		commands: { registerCommand: () => ({ dispose() { } }) },
	} as Record<string, unknown>;
	return new Proxy(overrides, {
		has: () => true,
		get: (target, key) => target[key as string],
	});
});

import { formatCodingContext } from './codingAgentContextPrompt';

const input = { boundary: '# Workspace boundary\n\nx', rules: [], skillCatalog: '' };

test('a UI workspace gets the UI work block after the working style', () => {
	const text = formatCodingContext({ ...input, repoMap: 'src/App.tsx\nsrc/styles.css' });
	expect(text).toContain('# UI work');
	expect(text).toContain('responsive-check');
	expect(text).toContain('visual-critique');
	expect(text.indexOf('# Working style')).toBeLessThan(text.indexOf('# UI work'));
	expect(text.indexOf('# UI work')).toBeLessThan(text.indexOf('# Repository'));
});

test('a workspace with no UI files keeps the prompt unchanged', () => {
	const text = formatCodingContext({ ...input, repoMap: 'src/server.go\nsrc/db.go' });
	expect(text).not.toContain('# UI work');
});
