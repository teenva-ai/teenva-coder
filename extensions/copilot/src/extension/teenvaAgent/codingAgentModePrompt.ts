/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { agentModeFromChatMode } from '../../../../../teenva-agent/src/chat-selection.ts';
import type { AgentMode } from '../../../../../teenva-agent/src/types.ts';

/**
 * Debug contract added to the coding-agent prompt only while the chat mode is debug.
 * Copilot's system prompt stays in place; this is an extra block.
 */
export const CODING_AGENT_DEBUG_CONTRACT = `# Debug mode

State one hypothesis. Add the smallest log or test that can falsify it. Mark a temporary log with TEENVA_DEBUG. Ask the user to reproduce or run the test. Make the fix. Remove every TEENVA_DEBUG marker before task_complete.`;

/** One line inside `<user_input>` when Ask, Plan, Agent, or Debug changes. */
export function codingAgentModeChangeNotice(previous: AgentMode, next: AgentMode): string {
	return `The mode changed from ${previous} to ${next}. Follow ${next} and stop obeying the previous mode.`;
}

/**
 * Notice for the user message that arrives after a mode change.
 * No previous turn means this is the first message, so there is nothing to stop obeying.
 * Edit and any unrecognized name are agent, so switching between those is not a change.
 */
export function codingAgentModeChangeNoticeForTurn(hasPreviousTurn: boolean, previousModeName: string | undefined, nextModeName: string | undefined): string | undefined {
	if (!hasPreviousTurn) {
		return undefined;
	}
	const previous = agentModeFromChatMode(previousModeName);
	const next = agentModeFromChatMode(nextModeName);
	if (previous === next) {
		return undefined;
	}
	return codingAgentModeChangeNotice(previous, next);
}

/** Chat mode for the `<user_input mode="...">` stamp. Ask, plan, agent, or debug. */
export function codingAgentUserInputMode(modeName: string | undefined): AgentMode {
	return agentModeFromChatMode(modeName);
}

/** Appends the debug contract when the chat mode is debug. Other modes leave the text unchanged. */
export function appendCodingAgentDebugOverlay(context: string, modeName: string | undefined): string {
	if (agentModeFromChatMode(modeName) !== 'debug') {
		return context;
	}
	return context ? `${context}\n\n${CODING_AGENT_DEBUG_CONTRACT}` : CODING_AGENT_DEBUG_CONTRACT;
}
