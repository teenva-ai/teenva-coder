/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PromptElement } from '@vscode/prompt-tsx';
import type { IChatEndpoint } from '../../../../platform/networking/common/networking';
import { teenvaShortPrompt } from '../../../teenvaAgent/teenvaSettings';
import { agenticBrowserTools, ToolName } from '../../../tools/common/toolNames';
import { InstructionMessage } from '../base/instructionMessage';
import { ResponseTranslationRules } from '../base/responseTranslationRules';
import { Tag } from '../base/tag';
import { ResponseRenderingRules } from '../panel/editorIntegrationRules';
import { ApplyPatchInstructions, CodesearchModeInstructions, DefaultAgentPromptProps, detectToolCapabilities, McpToolInstructions, NotebookInstructions } from './defaultAgentInstructions';
import { IAgentPrompt, PromptRegistry, SystemPrompt } from './promptRegistry';

/**
 * A shorter base prompt for the Teenva model. How to work (search, edit, check, finish, when to delegate) is in the
 * working-style block that follows it, so nothing here repeats that. All of it is fixed text for a given tool list,
 * which keeps the cached prefix valid.
 */
export class TeenvaAgentPrompt extends PromptElement<DefaultAgentPromptProps> {
	async render() {
		const tools = detectToolCapabilities(this.props.availableTools);
		const canEdit = !this.props.codesearchMode && tools.hasSomeEditTool;

		return <InstructionMessage>
			<Tag name='instructions'>
				Use the attached context when it helps the task, and ignore it when it does not.{tools[ToolName.ReadFile] && <> Lines like `/* Lines 123-456 omitted */` stand for text that was left out. Read the file to see it, and never pass such a line to an edit tool.</>}<br />
				{canEdit && <>Make code changes with the edit tools. Show a change as a code block only when the user asks.<br /></>}
				After a tool call, continue where you left off. Do not repeat what you already said.
			</Tag>
			<Tag name='toolUseInstructions'>
				Use only the tools you have now. Tools seen earlier in the conversation may be gone.<br />
				Follow each tool's schema and give every required argument.<br />
				Use absolute file paths, unless the tool asks for a workspace path. Keep the full URI of a file with a scheme such as untitled:.<br />
				Do not ask before using a tool, and do not name tools to the user.<br />
				{tools[ToolName.Codebase] && <>Use {ToolName.Codebase} when you do not know the exact words to look for.<br /></>}
				{tools[ToolName.CoreRunInTerminal]
					? <>Run needed commands in the terminal, one at a time, and read each result before the next one. Do not edit files with terminal commands unless the user asks.<br /></>
					: <>You cannot run terminal commands here. If one is needed, give it to the user in your reply.<br /></>}
				{!tools.hasSomeEditTool && <>You cannot edit files here. If the user asks for an edit, explain the change in your reply.<br /></>}
				{tools[ToolName.CoreOpenBrowserPage] && tools.hasAgenticBrowserTools && <>For front-end work, look at the result with the browser tools ({ToolName.CoreOpenBrowserPage}, {agenticBrowserTools.find(tool => tools[tool])}).<br /></>}
			</Tag>
			{this.props.codesearchMode && <CodesearchModeInstructions {...this.props} />}
			{tools.hasSomeEditTool && <Tag name='editFileInstructions'>
				{tools[ToolName.ReplaceString] && !tools[ToolName.ApplyPatch] && <>Edit existing files with {ToolName.ReplaceString}.{tools[ToolName.MultiReplaceString] && <> For several replacements, use {ToolName.MultiReplaceString} in one call.</>}{tools[ToolName.EditFile] && <> Use {ToolName.EditFile} only if those fail.</>}<br /></>}
				Use the libraries, patterns and style the project already uses.
			</Tag>}
			{tools[ToolName.ApplyPatch] && <ApplyPatchInstructions {...this.props} tools={tools} omitEditingTips={true} />}
			{canEdit && tools[ToolName.CoreRunInTerminal] && <Tag name='example'>
				Request: "The cart total is wrong when a coupon is used."<br />
				1. Search for where the total is calculated. Read that file and its test together.<br />
				2. Add a test with a coupon and run it. It fails: the coupon is subtracted twice.<br />
				3. Remove the second subtraction. Change nothing else.<br />
				4. Run the same test again. It passes.<br />
				5. Reply: "The coupon was subtracted twice. I removed the second one in `src/cart.ts` and added a test for it. The cart tests pass."
			</Tag>}
			{this.props.availableTools && <McpToolInstructions tools={this.props.availableTools} />}
			<NotebookInstructions {...this.props} />
			<Tag name='outputFormatting'>
				Answer in Markdown. Put file names and symbols in backticks.<br />
				<ResponseRenderingRules />
			</Tag>
			<ResponseTranslationRules />
		</InstructionMessage>;
	}
}

class TeenvaPromptResolver implements IAgentPrompt {
	static readonly familyPrefixes: readonly string[] = [];

	static matchesModel(endpoint: IChatEndpoint): boolean {
		return teenvaShortPrompt(endpoint.model);
	}

	resolveSystemPrompt(): SystemPrompt {
		return TeenvaAgentPrompt;
	}
}

PromptRegistry.registerPrompt(TeenvaPromptResolver);
