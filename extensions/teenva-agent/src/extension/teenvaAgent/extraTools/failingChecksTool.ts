/**
 * Read-only GitHub forge tool. Lists failing checks only. Does not push and does not ask for approval.
 */
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, LanguageModelToolInvocationOptions, LanguageModelToolInvocationPrepareOptions, LanguageModelToolResult, PreparedToolInvocation } from 'vscode';
import { capForgeOutput, failingCheckLines, forgeHeader } from '../../../../../../teenva-agent/src/forge.ts';
import { ToolName } from '../../tools/common/toolNames';
import { ICopilotTool, ToolRegistry } from '../../tools/common/toolsRegistry';
import { commandIsAvailable, directoryIsGitHubRepository, runArgv, textResult, toolOff, workspaceRoot } from './support';

const GH_CHECKS_ARGS = ['pr', 'checks'] as const;

class FailingChecksTool implements ICopilotTool<object> {
	public static readonly toolName: ToolName = 'failing_checks' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(_options: LanguageModelToolInvocationPrepareOptions<object>, _token: CancellationToken): PreparedToolInvocation {
		return { invocationMessage: 'Listing failing GitHub checks' };
	}

	async invoke(_options: LanguageModelToolInvocationOptions<object>, _token: CancellationToken): Promise<LanguageModelToolResult> {
		const off = toolOff('failing_checks');
		if (off) {
			return off;
		}
		const root = workspaceRoot();
		if (!root) {
			return textResult('Open a folder before using failing_checks.');
		}
		if (!await commandIsAvailable('gh')) {
			return textResult('failing_checks needs the gh command. Install GitHub CLI and try again.');
		}
		if (!await directoryIsGitHubRepository(root)) {
			return textResult('failing_checks needs a GitHub repository. This folder is not a GitHub repo.');
		}
		const result = await runArgv('gh', GH_CHECKS_ARGS, root);
		if (result.exitCode !== 0 && /spawn gh ENOENT/.test(result.output)) {
			return textResult('failing_checks needs the gh command. Install GitHub CLI and try again.');
		}
		const lines = failingCheckLines(result.output);
		if (lines !== 'No failing checks.' || looksLikeCheckReport(result.output) || result.exitCode === 0 || result.exitCode === 8) {
			return textResult(`${forgeHeader()}\n${capForgeOutput(lines)}`);
		}
		if (ghSaysNotGitHubRepo(result.output)) {
			return textResult('failing_checks needs a GitHub repository. This folder is not a GitHub repo.');
		}
		return textResult(`failing_checks failed (exit ${result.exitCode})\n${forgeHeader()}\n${capForgeOutput(result.output)}`);
	}
}

function looksLikeCheckReport(output: string): boolean {
	return output.split('\n').some(line => /(?:^|\s)(?:pass|fail|pending|skipping|cancel)(?:\s|$)/i.test(line));
}

function ghSaysNotGitHubRepo(output: string): boolean {
	return /not a git repository|no git remotes found|point to a known GitHub host|not a GitHub repository/i.test(output);
}

ToolRegistry.registerTool(FailingChecksTool);
