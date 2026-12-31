/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { agentModeFromChatMode } from '../../../../../teenva-agent/src/chat-selection.ts';
import type { AgentMode } from '../../../../../teenva-agent/src/types.ts';
import { isBroadAnalysis } from '../../../../../teenva-agent/src/request-kind.ts';
import { BUG_REPORT_NOTE, isBugReport } from '../../../../../teenva-agent/src/work-habits.ts';
import { workHabitsEnabled } from './codingAgentGuardSettings';

/**
 * Mode contracts added to the coding-agent prompt. Copilot's system prompt stays in place;
 * these blocks tell the model what this turn is allowed to do, the way Cursor's Ask / Plan /
 * Agent / Autopilot modes do.
 */
export const CODING_AGENT_ASK_CONTRACT = `# Ask mode

Answer the user's question. Use only read and search tools. Never edit files, create files, run a command that changes the workspace, or start an implementation. If the user asks you to change code, explain the change and tell them to switch to Agent or Plan.`;

export const CODING_AGENT_PLAN_CONTRACT = `# Plan mode

Research the codebase, then present a concrete implementation plan the user can approve. Do not edit files, create files, or run a command that changes the workspace. Do not switch yourself to Agent. Wait for the user to approve the plan and start implementation.`;

export const CODING_AGENT_AGENT_CONTRACT = `# Agent mode

Implement the request. Read the relevant code, make the edits, run the checks that show the change works, and finish with a short summary of what changed. For analysis and reports, do not edit files: gather the facts, then write the findings with the paths you checked.`;

export const CODING_AGENT_AUTOPILOT_CONTRACT = `# Autopilot

Keep going until the task is done. Do not stop to ask for confirmation on routine steps. When the work is complete, summarize what changed and call task_complete.`;

/** Autopilot only. Sent after the Autopilot contract, see {@link codingAgentModeContract}. */
export const CODING_AGENT_AUTOPILOT_DEFAULTS = `If something is unclear, choose a sensible default and state it instead of asking. If you are still blocked after trying a different approach, report the blocker and call task_complete.`;

/** Agent, with or without Autopilot. Always the last block, see {@link codingAgentModeContract}. */
export const CODING_AGENT_AGENT_QUESTIONS = `When the user only asks a question, answer it and do not edit files. A polite request such as "can we fix this" is work.`;

/**
 * Debug contract added to the coding-agent prompt only while the chat mode is debug.
 * Copilot's system prompt stays in place; this is an extra block.
 */
export const CODING_AGENT_DEBUG_CONTRACT = `# Debug mode

State one hypothesis. Add the smallest log or test that can falsify it. Mark a temporary log with TEENVA_DEBUG. Run the test or reproduce the problem yourself when you can. Ask the user to reproduce it only when you cannot. Make the fix. Remove every TEENVA_DEBUG marker before you finish.`;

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

/** Agent mode only: a bug report gets the short form of the Debug steps, because the mode picker does not offer Debug. */
export function codingAgentBugReportNote(modeName: string | undefined, message: string | undefined): string | undefined {
	if (message && isBroadAnalysis(message)) {
		return undefined;
	}
	return message && agentModeFromChatMode(modeName) === 'agent' && workHabitsEnabled() && isBugReport(message) ? BUG_REPORT_NOTE : undefined;
}

/** Chat mode for the `<user_input mode="...">` stamp. Ask, plan, agent, or debug. */
export function codingAgentUserInputMode(modeName: string | undefined): AgentMode {
	return agentModeFromChatMode(modeName);
}

/**
 * The contract for this chat mode. Autopilot is Agent plus the autopilot block.
 *
 * The order matters. The backend appends its own copy of the contracts unless the system message already holds
 * that text word for word: the Agent contract, a blank line, then the Autopilot contract. Those two must stay
 * unchanged and next to each other, so the extra sentences come after both.
 */
export function codingAgentModeContract(modeName: string | undefined, permissionLevel?: string): string {
	const mode = agentModeFromChatMode(modeName);
	const blocks: string[] = [];
	if (mode === 'ask') {
		blocks.push(CODING_AGENT_ASK_CONTRACT);
	} else if (mode === 'plan') {
		blocks.push(CODING_AGENT_PLAN_CONTRACT);
	} else if (mode === 'debug') {
		blocks.push(CODING_AGENT_DEBUG_CONTRACT);
	} else {
		blocks.push(CODING_AGENT_AGENT_CONTRACT);
	}
	if (mode !== 'ask' && mode !== 'plan' && permissionLevel?.trim().toLowerCase() === 'autopilot') {
		blocks.push(CODING_AGENT_AUTOPILOT_CONTRACT, CODING_AGENT_AUTOPILOT_DEFAULTS);
	}
	if (mode === 'agent') {
		blocks.push(CODING_AGENT_AGENT_QUESTIONS);
	}
	return blocks.join('\n\n');
}

/** Appends the mode contract. Other overlays (debug used to be the only one) go through here. */
export function appendCodingAgentModeOverlay(context: string, modeName: string | undefined, permissionLevel?: string): string {
	const contract = codingAgentModeContract(modeName, permissionLevel);
	return context ? `${context}\n\n${contract}` : contract;
}

/** Appends the debug contract when the chat mode is debug. Other modes leave the text unchanged. */
export function appendCodingAgentDebugOverlay(context: string, modeName: string | undefined): string {
	if (agentModeFromChatMode(modeName) !== 'debug') {
		return context;
	}
	return context ? `${context}\n\n${CODING_AGENT_DEBUG_CONTRACT}` : CODING_AGENT_DEBUG_CONTRACT;
}
