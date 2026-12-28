/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LanguageModelToolInformation } from 'vscode';

const state = vi.hoisted(() => ({ on: true }));
vi.mock('../../../../teenvaAgent/teenvaSettings', async importOriginal => ({
	...await importOriginal<typeof import('../../../../teenvaAgent/teenvaSettings')>(),
	teenvaShortPrompt: (model: string | undefined) => state.on && model === 'teenva-ai',
}));

import { MockEndpoint } from '../../../../../platform/endpoint/test/node/mockEndpoint';
import { messageToMarkdown } from '../../../../../platform/log/common/messageStringify';
import { DisposableStore } from '../../../../../util/vs/base/common/lifecycle';
import { IInstantiationService } from '../../../../../util/vs/platform/instantiation/common/instantiation';
import { createExtensionUnitTestingServices } from '../../../../test/node/services';
import { ToolName } from '../../../../tools/common/toolNames';
import { PromptRenderer } from '../../base/promptRenderer';
import '../allAgentPrompts';
import { DefaultAgentPrompt } from '../defaultAgentInstructions';
import { PromptRegistry } from '../promptRegistry';
import { TeenvaAgentPrompt } from '../teenvaPrompts';

const AGENT_TOOLS = [ToolName.ReadFile, ToolName.FindTextInFiles, ToolName.Codebase, ToolName.ReplaceString, ToolName.MultiReplaceString, ToolName.CreateFile, ToolName.CoreRunInTerminal, ToolName.CoreManageTodoList];
const ASK_TOOLS = [ToolName.ReadFile, ToolName.FindTextInFiles, ToolName.Codebase];

let disposables: DisposableStore;
let instantiation: IInstantiationService;

beforeEach(() => {
	state.on = true;
	disposables = new DisposableStore();
	instantiation = disposables.add(createExtensionUnitTestingServices()).createTestingAccessor().get(IInstantiationService);
});
afterEach(() => disposables.dispose());

async function render(prompt: typeof TeenvaAgentPrompt | typeof DefaultAgentPrompt, names: readonly ToolName[], codesearchMode = false): Promise<string> {
	const endpoint = instantiation.createInstance(MockEndpoint, 'teenva-ai');
	const availableTools = names.map(name => ({ name, description: '', inputSchema: {}, tags: [], source: undefined }) as unknown as LanguageModelToolInformation);
	const { messages } = await PromptRenderer.create(instantiation, endpoint, prompt, { availableTools, modelFamily: 'teenva-ai', codesearchMode }).render();
	return messages.map(message => messageToMarkdown(message)).join('\n');
}

test('only the Teenva model gets the short prompt, and only while the setting is on', async () => {
	const resolve = async (model: string) => (await PromptRegistry.resolveAllCustomizations(instantiation, instantiation.createInstance(MockEndpoint, model))).SystemPrompt;
	expect(await resolve('teenva-ai')).toBe(TeenvaAgentPrompt);
	expect(await resolve('gpt-4.1')).not.toBe(TeenvaAgentPrompt);
	state.on = false;
	expect(await resolve('teenva-ai')).not.toBe(TeenvaAgentPrompt);
});

test('it is clearly shorter than the default prompt and the same on every render', async () => {
	const short = await render(TeenvaAgentPrompt, AGENT_TOOLS);
	const standard = await render(DefaultAgentPrompt, AGENT_TOOLS);
	expect(short.length).toBeLessThan(standard.length * 0.75);
	expect(await render(TeenvaAgentPrompt, AGENT_TOOLS)).toBe(short);
});

test('Agent mode gets the edit rules and the example, Ask mode gets neither', async () => {
	const agent = await render(TeenvaAgentPrompt, AGENT_TOOLS);
	expect(agent).toContain('<editFileInstructions>');
	expect(agent).toContain('<example>');
	expect(agent).not.toContain('You cannot');
	const ask = await render(TeenvaAgentPrompt, ASK_TOOLS, true);
	expect(ask).not.toContain('<editFileInstructions>');
	expect(ask).not.toContain('<example>');
	expect(ask).toContain('You cannot edit files here');
});
