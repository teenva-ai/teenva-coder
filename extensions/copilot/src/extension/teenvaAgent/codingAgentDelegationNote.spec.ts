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

import { DELEGATION_NOTE } from '../../../../../teenva-agent/src/working-style';
import { formatCodingContext } from './codingAgentContextPrompt';

const input = { boundary: '# Workspace boundary\n\nx', rules: [], skillCatalog: '' };

test('the delegation block is in the working style by default', () => {
	state.delegationNote = undefined;
	const text = formatCodingContext(input);
	expect(text).toContain(DELEGATION_NOTE);
	expect(text.indexOf('# Working style')).toBeLessThan(text.indexOf('# Delegating'));
});

test('teenva.agent.delegationNote = false removes only that block', () => {
	state.delegationNote = false;
	const text = formatCodingContext(input);
	expect(text).not.toContain('# Delegating');
	expect(text).toContain('# Doing it right');
});
