/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { agentModeFromChatMode } from '../../../../../teenva-agent/src/chat-selection.ts';
import { planModeBlockReason } from '../../../../../teenva-agent/src/plan-guard.ts';
import { useCopilotAgentLoop } from './copilotLoopSetting';

/** Workbench `runInTerminal` calls this before the shell starts. */
export const PLAN_MODE_TERMINAL_BLOCK_COMMAND = 'teenva.ai.planModeTerminalBlock';

/**
 * Plan mode refuses a shell command, including `bash -c "rm …"`.
 * `planModeBlockReason` already walks wrapper scripts. Other modes, and a
 * disabled Copilot loop, leave the command alone.
 */
export function planModeTerminalBlock(command: string, modeName: string | undefined): string | undefined {
	if (!useCopilotAgentLoop()) {
		return undefined;
	}
	if (agentModeFromChatMode(modeName) !== 'plan') {
		return undefined;
	}
	return planModeBlockReason(command);
}

let registered = false;

export function registerPlanModeTerminalGuard(): void {
	if (registered) {
		return;
	}
	registered = true;
	vscode.commands.registerCommand(PLAN_MODE_TERMINAL_BLOCK_COMMAND, (command: unknown, modeName: unknown) => {
		return planModeTerminalBlock(
			typeof command === 'string' ? command : '',
			typeof modeName === 'string' ? modeName : undefined,
		);
	});
}

registerPlanModeTerminalGuard();
