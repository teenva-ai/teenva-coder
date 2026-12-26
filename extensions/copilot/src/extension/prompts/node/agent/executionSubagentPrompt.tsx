/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PromptElement, PromptSizing, SystemMessage, UserMessage } from '@vscode/prompt-tsx';
import { GenericBasePromptElementProps } from '../../../context/node/resolvers/genericPanelIntentInvocation';
import { ToolName } from '../../../tools/common/toolNames';
import { CopilotToolMode } from '../../../tools/common/toolsRegistry';
import { SafetyRules } from '../base/safetyRules';
import { TerminalStatePromptElement } from '../base/terminalState';
import { ChatToolCalls } from '../panel/toolCalling';

export interface ExecutionSubagentPromptProps extends GenericBasePromptElementProps {
	readonly maxExecutionTurns: number;
	readonly turnWisePrompting: boolean;
	/** True if a previous {@link ToolName.CoreRunInTerminal} call timed out or was
	 * invoked in async/background mode; the model is told to stop calling tools
	 * and emit its `<final_answer>`. */
	readonly hasBackgroundCommand?: boolean;
}

/**
 * Prompt for the execution subagent that uses custom execution instructions
 * instead of the default agent system prompt.
 */
export class ExecutionSubagentPrompt extends PromptElement<ExecutionSubagentPromptProps> {
	async render(state: void, sizing: PromptSizing) {
		const { conversation, toolCallRounds, toolCallResults } = this.props.promptContext;

		// Render the execution instruction from the conversation
		const executionInstruction = conversation?.turns[0]?.request.message;

		// Check if we're at the last turn (to align with training where we coax final answer)
		const currentTurn = toolCallRounds?.length ?? 0;
		const isLastTurn = currentTurn >= this.props.maxExecutionTurns - 1;
		const remainingTurns = Math.max(this.props.maxExecutionTurns - currentTurn, 1);

		return (
			<>
				<SystemMessage priority={1000}>
					You run terminal commands to complete one small task. The task may suggest commands. Change them when they do not fit the project.<br />
					<br />
					<SafetyRules />
					<br />
					Rules for {ToolName.CoreRunInTerminal}:<br />
					- Use mode="sync" and leave out timeout.<br />
					- Make one call per turn and wait for its result.<br />
					- Run only commands that end on their own, not servers or watchers.<br />
					- If a command may ask for confirmation, add a flag such as --yes.<br />
					<br />
					When you are done, reply with only this block, with one entry per command. For a command that failed, include the key error lines.<br />
					<br />
					&lt;final_answer&gt;<br />
					Command: make<br />
					Summary: Failed. No Makefile found.<br />
					<br />
					Command: cmake . && make<br />
					Summary: Build passed.<br />
					&lt;/final_answer&gt;<br />
				</SystemMessage>
				<UserMessage priority={800}>
					<TerminalStatePromptElement sessionId={conversation?.sessionId} />
				</UserMessage>
				<UserMessage priority={900}>{executionInstruction}</UserMessage>
				<ChatToolCalls
					priority={899}
					flexGrow={2}
					promptContext={this.props.promptContext}
					toolCallRounds={toolCallRounds}
					toolCallResults={toolCallResults}
					toolCallMode={CopilotToolMode.FullContext}
				/>
				{this.props.turnWisePrompting ? (
					<UserMessage priority={900}>
						You have {remainingTurns} of {this.props.maxExecutionTurns} allotted iterations remaining. When one iteration remains, do not call tools; return only the &lt;final_answer&gt;.
					</UserMessage>
				) : isLastTurn && (
					<UserMessage priority={900}>
						OK, your allotted iterations are finished. Show the &lt;final_answer&gt;.
					</UserMessage>
				)}
				{!isLastTurn && this.props.hasBackgroundCommand && (
					<UserMessage priority={900}>
						One or more commands are running in the background. You do not have the ability to monitor them. Show the &lt;final_answer&gt;.
					</UserMessage>
				)}
			</>
		);
	}
}