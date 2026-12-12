/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect, test } from 'vitest';
import { agentModeFromChatMode } from '../../../../../teenva-agent/src/chat-selection.ts';
import {
	CODING_AGENT_DEBUG_CONTRACT,
	appendCodingAgentDebugOverlay,
	codingAgentModeChangeNotice,
	codingAgentModeChangeNoticeForTurn,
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
	expect(CODING_AGENT_DEBUG_CONTRACT).toContain('task_complete');
	expect(CODING_AGENT_DEBUG_CONTRACT).toContain('State one hypothesis.');
	expect(CODING_AGENT_DEBUG_CONTRACT).toContain('Ask the user to reproduce or run the test.');
});
