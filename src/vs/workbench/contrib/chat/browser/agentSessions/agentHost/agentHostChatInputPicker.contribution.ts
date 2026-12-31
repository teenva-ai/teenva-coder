/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../../base/common/codicons.js';
import { localize2 } from '../../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { ContextKeyExpr } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IsSessionsWindowContext, WorkspaceFolderCountContext } from '../../../../../common/contextkeys.js';
import { ChatContextKeys, ChatContextKeyExprs } from '../../../common/actions/chatContextKeys.js';
import { agentHostWorktreeChoicesWhen, ChatAgentHostFolderChipVisible } from './agentHostNewWorktreeToggle.js';

/**
 * Agent-host pickers live under `MenuId.ChatInputSecondary` group
 * `'navigation'` because non-navigation groups are routed to the overflow
 * menu by VS Code's menu/toolbar convention.
 *
 * Order layout in the secondary toolbar (existing items annotated):
 *   0    OpenSessionTargetPickerAction        (Copilot CLI - Agent Host)
 *   0.5  OpenDelegationPickerAction
 *   0.7  OpenAgentHostModePickerAction        (NEW — Mode)
 *   0.8  OpenAgentHostAutoApprovePickerAction (NEW — Auto-Approve)
 *   1    OpenPermissionPickerAction           (Manual permissions)
 *   1.1  OpenAgentHostFolderPickerAction      (NEW — Folder, multi-root only;
 *                                              ordered last to match the
 *                                              extension-host Copilot CLI)
 */

export class OpenAgentHostFolderPickerAction extends Action2 {
	static readonly ID = 'workbench.action.chat.openAgentHostFolderPicker';
	constructor() {
		super({
			id: OpenAgentHostFolderPickerAction.ID,
			title: localize2('agentHost.folderPicker', "Folder"),
			f1: false,
			// The working directory is an argument to session creation and is
			// fixed once the session has started (its first request), so the
			// chip stays visible afterwards, when it offers a real choice, but
			// is disabled.
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeys.chatSessionIsEmpty),
			menu: [{
				id: MenuId.ChatInputSecondary,
				group: 'navigation',
				order: 1.1,
				// Only relevant when there is more than one root folder to choose
				// from and we are in a regular editor window (the agent sessions
				// window has its own workspace picker). Ordered last in the chip
				// row to match the extension-host Copilot CLI layout.
				when: ContextKeyExpr.and(
					ChatContextKeyExprs.isAgentHostSession,
					WorkspaceFolderCountContext.greater(1),
					IsSessionsWindowContext.negate(),
					// Equal-peer providers add every workspace folder automatically, so they do not need a primary picker.
					ChatContextKeys.chatAgentHostHasImmutablePrimaryWorkingDirectory,
					// Hidden by default; the harness decision reveals the picker (e.g. when several folders carry hooks),
					// so the chip never flashes visible-then-hidden while the decision is resolving.
					ChatContextKeys.chatAgentHostFolderPickerVisible,
				),
			}, {
				id: MenuId.ChatInputSecondary,
				group: 'navigation',
				order: 1.1,
				// With worktree support, a window with a single local folder offers New Worktree, the folder and its
				// worktrees; only while that is more than the folder, and not where a New Worktree checkbox stands in for it
				when: ContextKeyExpr.and(agentHostWorktreeChoicesWhen, ChatAgentHostFolderChipVisible),
			}],
		});
	}
	override async run(): Promise<void> { /* the action view item handles interaction */ }
}

export class OpenAgentHostModePickerAction extends Action2 {
	static readonly ID = 'workbench.action.chat.openAgentHostModePicker';
	constructor() {
		super({
			id: OpenAgentHostModePickerAction.ID,
			title: localize2('agentHost.modePicker', "Agent Mode"),
			f1: false,
			precondition: ChatContextKeys.enabled,
			// Teenva: Plan / Autopilot live in the unified Agent/Ask mode dropdown.
			menu: [],
		});
	}
	override async run(): Promise<void> { /* the action view item handles interaction */ }
}

export class OpenAgentHostAutoApprovePickerAction extends Action2 {
	static readonly ID = 'workbench.action.chat.openAgentHostAutoApprovePicker';
	constructor() {
		super({
			id: OpenAgentHostAutoApprovePickerAction.ID,
			title: localize2('agentHost.autoApprovePicker', "Auto-Approve"),
			icon: Codicon.settingsGear,
			f1: false,
			precondition: ChatContextKeys.enabled,
			// Teenva: permissions chrome is rendered on the messages panel (not a menu).
			menu: [],
		});
	}
	override async run(): Promise<void> { /* the action view item handles interaction */ }
}

export function getAgentHostPickerProperty(actionId: string): string | undefined {
	switch (actionId) {
		case OpenAgentHostModePickerAction.ID:
			return SessionConfigKey.Mode;
		case OpenAgentHostAutoApprovePickerAction.ID:
			return SessionConfigKey.AutoApprove;
		default:
			return undefined;
	}
}

registerAction2(OpenAgentHostModePickerAction);
registerAction2(OpenAgentHostAutoApprovePickerAction);
registerAction2(OpenAgentHostFolderPickerAction);
