/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ToolName } from '../tools/common/toolNames';

/**
 * A user message that is only `/shell` or `/shell` plus a command.
 * The command is the text after `/shell`, with surrounding whitespace removed
 * and the rest unchanged. Anything else, including `/shellfoo`, is not a match.
 */
const LITERAL_SHELL = /^\s*\/shell(?:\s+([\s\S]*\S))?\s*$/;

export type LiteralShellMatch = { readonly command: string } | { readonly missing: true };

export function literalShellCommand(message: string): LiteralShellMatch | undefined {
	const match = LITERAL_SHELL.exec(message);
	if (!match) {
		return undefined;
	}
	if (match[1] === undefined || match[1].length === 0) {
		return { missing: true };
	}
	return { command: match[1] };
}

/**
 * Runs the typed command through `run_in_terminal`. Confirmation is the tool's
 * own prompt. The model is not asked to rewrite or plan the command.
 */
export async function runLiteralShellCommand(
	request: vscode.ChatRequest,
	token: vscode.CancellationToken,
	shell: LiteralShellMatch,
): Promise<vscode.ChatResult> {
	if ('missing' in shell) {
		return { errorDetails: { message: vscode.l10n.t('run_in_terminal: /shell needs a command.') } };
	}

	try {
		await vscode.lm.invokeTool(ToolName.CoreRunInTerminal, {
			toolInvocationToken: request.toolInvocationToken,
			input: {
				command: shell.command,
				explanation: 'Run the command exactly as typed.',
				goal: 'Run the user command.',
				mode: 'sync',
			},
		}, token);
		return {};
	} catch (err) {
		if (token.isCancellationRequested || isCancellation(err)) {
			return {};
		}
		const message = err instanceof Error ? err.message : String(err);
		return { errorDetails: { message } };
	}
}

function isCancellation(err: unknown): boolean {
	return err instanceof vscode.CancellationError
		|| (err instanceof Error && (err.name === 'Canceled' || err.name === 'Cancelled'));
}
