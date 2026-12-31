/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

/** On by default. Chat always uses Copilot's loop. This setting turns Teenva policies on. */
export const TEENVA_USE_COPILOT_LOOP = 'teenva.agent.codingPolicies.enabled';

export function useCopilotAgentLoop(): boolean {
	const configuration = vscode.workspace?.getConfiguration?.();
	if (!configuration) {
		return true;
	}
	// The package.json default is true. Only an explicit false turns the policies off.
	return configuration.get<boolean>(TEENVA_USE_COPILOT_LOOP) !== false;
}

export const TEENVA_ALLOW_OUTSIDE_WORKSPACE = 'teenva.agent.allowOutsideWorkspace';

/** Off by default. When true, file and shell writes outside the open folders are not blocked. */
export function allowOutsideWorkspace(): boolean {
	return vscode.workspace?.getConfiguration?.()?.get<boolean>(TEENVA_ALLOW_OUTSIDE_WORKSPACE) === true;
}
