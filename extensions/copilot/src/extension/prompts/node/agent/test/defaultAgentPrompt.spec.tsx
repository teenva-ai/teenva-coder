/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PromptElement, Raw, SystemMessage } from '@vscode/prompt-tsx';
import type { LanguageModelToolInformation } from 'vscode';
import { afterAll, beforeAll, expect, suite, test } from 'vitest';
import { ChatLocation } from '../../../../../platform/chat/common/commonTypes';
import { CodeGenerationTextInstruction, ConfigKey, IConfigurationService } from '../../../../../platform/configuration/common/configurationService';
import { MockEndpoint } from '../../../../../platform/endpoint/test/node/mockEndpoint';
import { ITestingServicesAccessor } from '../../../../../platform/test/node/services';
import { IInstantiationService } from '../../../../../util/vs/platform/instantiation/common/instantiation';
import { ChatVariablesCollection } from '../../../../prompt/common/chatVariablesCollection';
import { IBuildPromptContext } from '../../../../prompt/common/intents';
import { createExtensionUnitTestingServices } from '../../../../test/node/services';
import { ToolName } from '../../../../tools/common/toolNames';
import { PromptRenderer } from '../../base/promptRenderer';
import { SafetyRules } from '../../base/safetyRules';
import { AgentPrompt } from '../agentPrompt';
import { PromptRegistry } from '../promptRegistry';

class SharedSafetyRules extends PromptElement {
	render() {
		return <SystemMessage><SafetyRules /></SystemMessage>;
	}
}

const PROJECT_STYLE = 'Use the libraries, patterns and style the project already uses.';

suite('Default agent prompt', () => {
	let accessor: ITestingServicesAccessor;

	beforeAll(() => {
		accessor = createExtensionUnitTestingServices().createTestingAccessor();
		accessor.get(IConfigurationService).setConfig(ConfigKey.CodeGenerationInstructions, [{ text: 'project rule' } satisfies CodeGenerationTextInstruction]);
	});

	afterAll(() => accessor.dispose());

	function textOf(messages: readonly Raw.ChatMessage[]): string {
		return messages.map(message => message.content.map(part => part.type === Raw.ChatCompletionContentPartKind.Text ? part.text : '').join('')).join('\n');
	}

	async function render(toolNames: ToolName[], context: Partial<IBuildPromptContext> = {}): Promise<string> {
		const instantiationService = accessor.get(IInstantiationService);
		const endpoint = instantiationService.createInstance(MockEndpoint, 'teenva-ai');
		const availableTools = toolNames.map((name): LanguageModelToolInformation => ({ name, description: '', inputSchema: undefined, tags: [], source: undefined }));
		const { messages } = await PromptRenderer.create(instantiationService, endpoint, AgentPrompt, {
			priority: 1,
			endpoint,
			location: ChatLocation.Panel,
			promptContext: {
				chatVariables: new ChatVariablesCollection(),
				history: [],
				query: 'hello',
				tools: { availableTools, toolInvocationToken: null as never, toolReferences: [] },
				...context,
			},
			customizations: await PromptRegistry.resolveAllCustomizations(instantiationService, endpoint),
		}).render();
		return textOf(messages);
	}

	test('names Teenva AI once and keeps the tone line out of the shared safety rules', async () => {
		const rendered = await render([]);
		expect(rendered).toContain('You are Teenva AI, a coding agent in this workspace.\nIf asked for your name or model, say Teenva AI.\n');
		expect(rendered).toContain('Write in a plain, friendly tone.');
		expect(rendered).not.toMatch(/GitHub Copilot|Microsoft content policies|short and impersonal/);

		const instantiationService = accessor.get(IInstantiationService);
		const endpoint = instantiationService.createInstance(MockEndpoint, 'teenva-ai');
		const shared = textOf((await PromptRenderer.create(instantiationService, endpoint, SharedSafetyRules, {}).render()).messages);
		expect(shared).toContain('Keep your answers short and impersonal.');
		expect(shared).not.toMatch(/friendly tone|Microsoft/);
	});

	test.each<{ name: string; tools: ToolName[]; expected: string | undefined }>([
		{ name: 'replace', tools: [ToolName.ReplaceString], expected: `Edit existing files with ${ToolName.ReplaceString}.\n` },
		{ name: 'replace and multi replace', tools: [ToolName.ReplaceString, ToolName.MultiReplaceString], expected: `Edit existing files with ${ToolName.ReplaceString}. For several replacements, use ${ToolName.MultiReplaceString} in one call.\n` },
		{ name: 'all three', tools: [ToolName.ReplaceString, ToolName.MultiReplaceString, ToolName.EditFile], expected: `Edit existing files with ${ToolName.ReplaceString}. For several replacements, use ${ToolName.MultiReplaceString} in one call. Use ${ToolName.EditFile} only if those fail.\n` },
		{ name: 'insert edit only', tools: [ToolName.EditFile], expected: undefined },
		{ name: 'apply patch', tools: [ToolName.ApplyPatch, ToolName.ReplaceString], expected: undefined },
	])('edit rules with $name', async ({ tools, expected }) => {
		const rendered = await render(tools);
		expect(rendered).toContain(`<editFileInstructions>\n${expected ?? ''}${PROJECT_STYLE}\n`);
		expect(rendered.split(PROJECT_STYLE)).toHaveLength(2);
		expect(rendered).toContain('Make code changes with the edit tools.');
		expect(rendered).not.toMatch(/You cannot edit files here|popular external library|Do not loop more than 3 times/);
	});

	test('without edit and terminal tools it says so and sends no edit rules', async () => {
		const rendered = await render([ToolName.ReadFile]);
		expect(rendered).toContain('You cannot edit files here. If the user asks for an edit, explain the change in your reply.');
		expect(rendered).toContain('You cannot run terminal commands here. If one is needed, give it to the user in your reply.');
		expect(rendered).not.toMatch(/editFileInstructions|Make code changes with the edit tools|When a command is needed/);
	});

	test('sends no empty tags, and the reminder tag only for notebooks', async () => {
		for (const tools of [[], [ToolName.ReadFile], [ToolName.ReplaceString, ToolName.EditFile]]) {
			const rendered = await render(tools);
			expect(rendered).not.toMatch(/<(\w+)>\s*<\/\1>/);
			expect(rendered).not.toContain('reminderInstructions');
		}
		expect(await render([], { query: 'fix this jupyter notebook' })).toMatch(/<reminderInstructions>\nDo not show Cell IDs to the user\.\n+<\/reminderInstructions>/);
	});

	test('mode, custom instruction and Autopilot blocks make no competing claims', async () => {
		accessor.get(IConfigurationService).setConfig(ConfigKey.CustomInstructionsInSystemMessage, false);
		const rendered = await render([], {
			modeInstructions: { name: 'Plan', content: 'mode text' },
			request: { permissionLevel: 'autopilot' } as IBuildPromptContext['request'],
		});
		expect(rendered).toContain('You are in "Plan" mode. These are the instructions for this mode:\n\nmode text');
		expect(rendered).toContain('Follow these project and user instructions when you write code.\n<instructions>');
		expect(rendered).not.toMatch(/take precedence over any instructions above|You can ignore an instruction|you MUST provide a brief text summary/);
	});
});
