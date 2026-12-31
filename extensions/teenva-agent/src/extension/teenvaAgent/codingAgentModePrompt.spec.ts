/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, test } from 'vitest';
import { agentModeFromChatMode } from '../../../../../teenva-agent/src/chat-selection.ts';
import {
	CODING_AGENT_AGENT_CONTRACT,
	CODING_AGENT_AGENT_QUESTIONS,
	CODING_AGENT_ASK_CONTRACT,
	CODING_AGENT_AUTOPILOT_CONTRACT,
	CODING_AGENT_AUTOPILOT_DEFAULTS,
	CODING_AGENT_DEBUG_CONTRACT,
	CODING_AGENT_PLAN_CONTRACT,
	appendCodingAgentDebugOverlay,
	appendCodingAgentModeOverlay,
	codingAgentModeChangeNotice,
	codingAgentModeChangeNoticeForTurn,
	codingAgentModeContract,
	codingAgentUserInputMode,
} from './codingAgentModePrompt';

test('chat mode names become ask, plan, agent, or debug', () => {
	expect(agentModeFromChatMode('Ask')).toBe('ask');
	expect(agentModeFromChatMode('Plan')).toBe('plan');
	expect(agentModeFromChatMode('Debug')).toBe('debug');
	expect(agentModeFromChatMode('Edit')).toBe('agent');
	expect(codingAgentUserInputMode('Agent')).toBe('agent');
	expect(codingAgentUserInputMode(undefined)).toBe('agent');
});

test('mode change notice is one line and only when the mode changes', () => {
	expect(codingAgentModeChangeNoticeForTurn(false, 'agent', 'plan')).toBeUndefined();
	expect(codingAgentModeChangeNoticeForTurn(true, 'Agent', 'Edit')).toBeUndefined();
	expect(codingAgentModeChangeNoticeForTurn(true, 'agent', 'agent')).toBeUndefined();
	expect(codingAgentModeChangeNoticeForTurn(true, 'Agent', 'Plan')).toBe(
		'The mode changed from agent to plan. Follow plan and stop obeying the previous mode.',
	);
	expect(codingAgentModeChangeNotice('debug', 'ask')).toBe(
		'The mode changed from debug to ask. Follow ask and stop obeying the previous mode.',
	);
});

test('debug contract is added only for debug mode', () => {
	expect(appendCodingAgentDebugOverlay('rules', 'Plan')).toBe('rules');
	expect(appendCodingAgentDebugOverlay('', 'agent')).toBe('');
	expect(appendCodingAgentDebugOverlay('', 'Debug')).toBe(CODING_AGENT_DEBUG_CONTRACT);
	expect(appendCodingAgentDebugOverlay('rules', 'debug')).toBe(`rules\n\n${CODING_AGENT_DEBUG_CONTRACT}`);
	expect(CODING_AGENT_DEBUG_CONTRACT).toContain('TEENVA_DEBUG');
	// task_complete is offered only in Autopilot.
	expect(CODING_AGENT_DEBUG_CONTRACT).not.toContain('task_complete');
	expect(CODING_AGENT_DEBUG_CONTRACT).toContain('State one hypothesis.');
	expect(CODING_AGENT_DEBUG_CONTRACT).toContain('Run the test or reproduce the problem yourself when you can. Ask the user to reproduce it only when you cannot.');
});

test('each chat mode gets its own contract, and autopilot adds the keep-going block', () => {
	expect(codingAgentModeContract('Ask')).toBe(CODING_AGENT_ASK_CONTRACT);
	expect(codingAgentModeContract('Plan')).toBe(CODING_AGENT_PLAN_CONTRACT);
	expect(codingAgentModeContract('Agent')).toBe(`${CODING_AGENT_AGENT_CONTRACT}\n\n${CODING_AGENT_AGENT_QUESTIONS}`);
	expect(codingAgentModeContract('Debug')).toBe(CODING_AGENT_DEBUG_CONTRACT);
	expect(codingAgentModeContract('Debug', 'autopilot')).toBe([CODING_AGENT_DEBUG_CONTRACT, CODING_AGENT_AUTOPILOT_CONTRACT, CODING_AGENT_AUTOPILOT_DEFAULTS].join('\n\n'));
	expect(codingAgentModeContract('Ask', 'autopilot')).toBe(CODING_AGENT_ASK_CONTRACT);
	expect(appendCodingAgentModeOverlay('rules', 'Ask')).toContain('Never edit files');
	expect(appendCodingAgentModeOverlay('rules', 'Plan')).toContain('present a concrete implementation plan');
	expect(CODING_AGENT_ASK_CONTRACT).toContain('switch to Agent or Plan');
	expect(CODING_AGENT_PLAN_CONTRACT).toContain('Wait for the user to approve');
});

test('agent output holds the backend contracts in one piece, with the extra sentences after them', () => {
	// Copied from CODER_MODE_CONTRACTS in backend/tnv/utils/payload.py. The backend appends this text again
	// unless the system message contains it word for word.
	const backendAgent = '# Agent mode\n\n'
		+ 'Implement the request. Read the relevant code, make the edits, run the checks that show the '
		+ 'change works, and finish with a short summary of what changed. For analysis and reports, do '
		+ 'not edit files: gather the facts, then write the findings with the paths you checked.';
	const backendAutopilot = '# Autopilot\n\n'
		+ 'Keep going until the task is done. Do not stop to ask for confirmation on routine steps. '
		+ 'When the work is complete, summarize what changed and call task_complete.';
	const defaults = 'If something is unclear, choose a sensible default and state it instead of asking. If you are still blocked after trying a different approach, report the blocker and call task_complete.';
	const questions = 'When the user only asks a question, answer it and do not edit files. A polite request such as "can we fix this" is work.';

	expect(appendCodingAgentModeOverlay('rules', 'Agent')).toBe(`rules\n\n${backendAgent}\n\n${questions}`);
	expect(appendCodingAgentModeOverlay('rules', 'Agent', 'autopilot')).toBe(`rules\n\n${backendAgent}\n\n${backendAutopilot}\n\n${defaults}\n\n${questions}`);
});
