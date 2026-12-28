/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

export const TEENVA_MEMORY_MAX_MB = 'teenva.agent.memory.maxMB';

/** The RAM limit the user chose. Undefined uses a share of this computer's RAM. */
export function agentMemoryMaxMB(): number | undefined {
	const value = vscode.workspace?.getConfiguration?.()?.get<number>(TEENVA_MEMORY_MAX_MB);
	return typeof value === 'number' && value > 0 ? value : undefined;
}
