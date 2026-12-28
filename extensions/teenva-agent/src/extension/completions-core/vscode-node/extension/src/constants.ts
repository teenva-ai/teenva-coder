/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Commands ending with "Client" refer to the command ID used in the legacy Copilot extension.
// - These IDs should not appear in the package.json file
// - These IDs should be registered to support all functionality (except if this command needs to be supported when both extensions are loaded/active).
// Commands ending with "Chat" refer to the command ID used in the Copilot Chat extension.
// - These IDs should be used in package.json
// - These IDs should only be registered if they appear in the package.json (meaning the command palette) or if the command needs to be supported when both extensions are loaded/active.

export const CMDOpenPanelClient = 'teenva.agent.generate';
export const CMDOpenPanelChat = 'teenva.agent.chat.openSuggestionsPanel'; // "teenva.agent.chat.generate" is already being used

export const CMDAcceptCursorPanelSolutionClient = 'teenva.agent.acceptCursorPanelSolution';
export const CMDNavigatePreviousPanelSolutionClient = 'teenva.agent.previousPanelSolution';
export const CMDNavigateNextPanelSolutionClient = 'teenva.agent.nextPanelSolution';

export const CMDToggleStatusMenuClient = 'teenva.agent.toggleStatusMenu';
export const CMDToggleStatusMenuChat = 'teenva.agent.chat.toggleStatusMenu';

export const CMDEnableCompletionsChat = 'teenva.agent.chat.completions.enable';
export const CMDDisableCompletionsChat = 'teenva.agent.chat.completions.disable';
export const CMDToggleCompletionsChat = 'teenva.agent.chat.completions.toggle';
export const CMDEnableCompletionsClient = 'teenva.agent.completions.enable';
export const CMDDisableCompletionsClient = 'teenva.agent.completions.disable';
export const CMDToggleCompletionsClient = 'teenva.agent.completions.toggle';

export const CMDOpenLogsClient = 'teenva.agent.openLogs';

// Existing chat command reused for diagnostics
export const CMDCollectDiagnosticsChat = 'teenva.agent.debug.collectDiagnostics';

// Context variable that enable/disable panel-specific commands
export const CopilotPanelVisible = 'teenva.agent.panelVisible';
