/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'node:path';
import { CancellationToken, LanguageModelToolInvocationOptions, LanguageModelToolInvocationPrepareOptions, LanguageModelToolResult, PreparedToolInvocation } from 'vscode';
import { addGitWorktree, removeGitWorktree } from '../../../../../../teenva-agent/src/worktree.ts';
import { ToolName } from '../../tools/common/toolNames';
import { ICopilotTool, ToolRegistry } from '../../tools/common/toolsRegistry';
import { directoryIsGitRepository, textResult, toolOff, workspaceRoot } from './support';

interface IBestOfNParams {
	prompt?: string;
	n?: number;
}

class BestOfNTool implements ICopilotTool<IBestOfNParams> {
	public static readonly toolName: ToolName = 'best_of_n' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<IBestOfNParams>, _token: CancellationToken): PreparedToolInvocation {
		const count = Number(options.input.n ?? 2);
		return { invocationMessage: `Preparing ${count === 3 ? 3 : 2} isolated worktrees` };
	}

	async invoke(options: LanguageModelToolInvocationOptions<IBestOfNParams>, _token: CancellationToken): Promise<LanguageModelToolResult> {
		const off = toolOff('best_of_n');
		if (off) {
			return off;
		}
		const prompt = String(options.input.prompt ?? '').trim();
		if (!prompt) {
			return textResult('best_of_n requires a prompt');
		}
		const count = Number(options.input.n ?? 2);
		if (count !== 2 && count !== 3) {
			return textResult('best_of_n accepts 2 or 3 attempts.');
		}
		const root = workspaceRoot();
		if (!root) {
			return textResult('Open a folder before using best_of_n.');
		}
		if (!await directoryIsGitRepository(root)) {
			return textResult('best_of_n needs a git repository. This session stays on the current tree.');
		}

		const created: string[] = [];
		try {
			for (let index = 0; index < count; index++) {
				const dir = await addGitWorktree(root, String(index + 1));
				if (checkoutIsParent(root, dir)) {
					await removeOutsideParent(root, dir);
					await removeCreated(root, created);
					return textResult('best_of_n refused: the parent working tree must not be the attempt checkout.');
				}
				created.push(dir);
			}
		} catch (error) {
			await removeCreated(root, created);
			const message = error instanceof Error ? error.message : String(error);
			return textResult(message);
		}

		const lines = created.map((dir, index) => `Attempt ${index + 1}: ${dir}`);
		return textResult([
			...lines,
			'',
			`Prompt: ${prompt}`,
			'Each checkout is a detached worktree outside the parent working tree. Nothing was pushed.',
		].join('\n'));
	}
}

function checkoutIsParent(root: string, checkout: string): boolean {
	const parent = path.resolve(root);
	const attempt = path.resolve(checkout);
	if (parent === attempt) {
		return true;
	}
	const relative = path.relative(parent, attempt);
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function removeCreated(root: string, checkouts: readonly string[]): Promise<void> {
	for (const checkout of checkouts) {
		await removeOutsideParent(root, checkout);
	}
}

async function removeOutsideParent(root: string, checkout: string): Promise<void> {
	if (checkoutIsParent(root, checkout)) {
		return;
	}
	await removeGitWorktree(root, checkout);
}

ToolRegistry.registerTool(BestOfNTool);
