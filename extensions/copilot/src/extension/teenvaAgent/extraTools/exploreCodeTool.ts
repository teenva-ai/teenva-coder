/**
 * explore_code: iterative multi-hop retrieval for any model. One call retrieves for a question, prints the best
 * code within a token budget, follows the project symbols that code uses (bounded rounds, no model calls inside),
 * and ends with Next steps. The model calls again with `follow` symbols to go deeper. Read-only.
 */
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, LanguageModelToolInvocationOptions, LanguageModelToolInvocationPrepareOptions, LanguageModelToolResult, PreparedToolInvocation } from 'vscode';
import { exploreCode, EXPLORE_DEFAULT_BUDGET, type CodeIndexHit } from '../../../../../../teenva-agent/src/index.ts';
import { ToolName } from '../../tools/common/toolNames';
import { ICopilotTool, ToolRegistry } from '../../tools/common/toolsRegistry';
import { normalizeExploreInput } from '../preRetrieval';
import { activeEditorPaths, outlineFor, SourceLines } from '../retrievalSources';
import { ensureWorkspaceCodeIndex } from '../workspaceSearchIndex';
import { textResult, toolOff, workspaceRoot } from './support';

interface IExploreCodeParams { question?: string; follow?: string[] }

class ExploreCodeTool implements ICopilotTool<IExploreCodeParams> {
	public static readonly toolName: ToolName = 'explore_code' as ToolName;
	public static readonly nonDeferred = true;

	prepareInvocation(options: LanguageModelToolInvocationPrepareOptions<IExploreCodeParams>, _token: CancellationToken): PreparedToolInvocation {
		const { question, follow } = normalizeExploreInput(options.input);
		const label = question || follow.join(', ') || 'the code';
		return { invocationMessage: `Exploring ${label.length > 80 ? `${label.slice(0, 79)}…` : label}` };
	}

	async invoke(options: LanguageModelToolInvocationOptions<IExploreCodeParams>, token: CancellationToken): Promise<LanguageModelToolResult> {
		const off = toolOff('explore_code');
		if (off) {
			return off;
		}
		const root = workspaceRoot();
		if (!root) {
			return textResult('Open a folder before using explore_code.');
		}
		const { question, follow } = normalizeExploreInput(options.input);
		if (!question && follow.length === 0) {
			return textResult('explore_code needs a "question", or "follow" symbol names.');
		}
		try {
			const index = await ensureWorkspaceCodeIndex(root);
			if (index.fileCount() === 0) {
				return textResult('The code index is empty (still building, or no source files). Use grep and read_file for now.');
			}
			const sources = new SourceLines(root);
			const activePaths = activeEditorPaths(root);
			const retrieve = async (query: string, limit: number): Promise<CodeIndexHit[]> => {
				const result = await index.queryAsync(query, limit, { activePaths });
				await sources.load(result.hits.map(hit => hit.path));
				return result.hits;
			};
			const define = async (name: string): Promise<CodeIndexHit[]> => {
				const found: CodeIndexHit[] = index.intel.definitions(name, '', 6).map(def => ({
					path: def.path,
					symbol: def.name,
					startLine: def.startLine,
					endLine: def.endLine,
					text: def.signature || `${def.kind} ${def.name}`,
					lane: 'symbol',
					score: def.score,
				}));
				await sources.load(found.map(hit => hit.path));
				return found;
			};
			const result = await exploreCode({ question, follow, tokenBudget: EXPLORE_DEFAULT_BUDGET }, {
				retrieve,
				define,
				readSpan: sources.readSpan,
				outline: outlineFor(index),
			});
			if (token.isCancellationRequested) {
				return textResult('explore_code was cancelled.');
			}
			if (result.pack.snippets.length === 0 && result.pack.signatureFiles.length === 0) {
				return textResult(`Nothing in the code index matched ${JSON.stringify(question || follow)}. Try grep with a literal string, or rephrase with names the code would use.`);
			}
			return textResult(result.text);
		} catch (error) {
			return textResult(`explore_code failed: ${error instanceof Error ? error.message : String(error)}. Use grep and read_file instead.`);
		}
	}
}

ToolRegistry.registerTool(ExploreCodeTool);
