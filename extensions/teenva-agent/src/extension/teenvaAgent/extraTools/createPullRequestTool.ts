/**
 * T4.5: Copilot has no language-model tool that opens a local pull request without pushing.
 * githubRepo and githubTextSearch are remote search, not this. create_pull_request is registered.
 */
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, LanguageModelToolInvocationOptions, LanguageModelToolInvocationPrepareOptions, LanguageModelToolResult, PreparedToolInvocation, ProviderResult } from 'vscode';
import { capForgeOutput, forgeHeader, pullRequestBase } from '../../../../../../teenva-agent/src/forge.ts';
import { ToolName } from '../../tools/common/toolNames';
import { ICopilotTool, ToolRegistry } from '../../tools/common/toolsRegistry';
import { useCopilotAgentLoop } from '../copilotLoopSetting';
import { blockedChatMode, runArgv, textResult, toolOff, workspaceRoot } from './support';

interface ICreatePullRequestParams {
	title?: string;
	body?: string;
	base?: string;
}

class CreatePullRequestTool implements ICopilotTool<ICreatePullRequestParams> {
	public static readonly toolName: ToolName = 'create_pull_request' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<ICreatePullRequestParams>, _token: CancellationToken): ProviderResult<PreparedToolInvocation> {
		if (!useCopilotAgentLoop()) {
			return { invocationMessage: 'create_pull_request is off unless teenva.agent.codingPolicies.enabled is enabled.' };
		}
		const blocked = blockedChatMode(options, 'create_pull_request');
		if (blocked) {
			return { invocationMessage: blocked };
		}
		const parsed = pullRequestInput(options.input);
		if ('error' in parsed) {
			return { invocationMessage: parsed.error };
		}
		return {
			invocationMessage: `Creating pull request ${parsed.title}`,
			confirmationMessages: {
				title: 'Create pull request',
				message: `Allow Teenva AI to create pull request "${parsed.title}"? This does not push.`,
			},
		};
	}

	async invoke(options: LanguageModelToolInvocationOptions<ICreatePullRequestParams>, _token: CancellationToken): Promise<LanguageModelToolResult> {
		const off = toolOff('create_pull_request');
		if (off) {
			return off;
		}
		const blocked = blockedChatMode(options, 'create_pull_request');
		if (blocked) {
			return textResult(blocked);
		}
		const parsed = pullRequestInput(options.input);
		if ('error' in parsed) {
			return textResult(parsed.error);
		}
		const root = workspaceRoot();
		if (!root) {
			return textResult('Open a folder before using create_pull_request.');
		}
		const args = ['pr', 'create', '--title', parsed.title.slice(0, 200), '--body', parsed.body.slice(0, 4_000)];
		if (parsed.base) {
			args.push('--base', parsed.base);
		}
		const result = await runArgv('gh', args, root);
		const output = `${forgeHeader()}\n${capForgeOutput(result.output)}`;
		if (result.exitCode !== 0) {
			return textResult(`create_pull_request failed (exit ${result.exitCode})\n${output}`);
		}
		return textResult(output);
	}
}

function pullRequestInput(input: ICreatePullRequestParams): { title: string; body: string; base?: string } | { error: string } {
	const title = String(input.title ?? '').trim();
	const body = String(input.body ?? '').trim();
	if (!title || title.includes('\n')) {
		return { error: 'create_pull_request requires a single-line title' };
	}
	if (!body) {
		return { error: 'create_pull_request requires a body' };
	}
	if (typeof input.base === 'string' && input.base.trim().length > 0) {
		const base = pullRequestBase(input.base);
		if (!base) {
			return { error: 'base must be a branch name' };
		}
		return { title, body, base };
	}
	return { title, body };
}

ToolRegistry.registerTool(CreatePullRequestTool);
