/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { packContext } from '../../../../../teenva-agent/src/code-index/context-pack.ts';
import type { CodeIndexHit } from '../../../../../teenva-agent/src/code-index/store.ts';
import { contextUsageEnabled } from '../../../../../teenva-agent/src/code-index/context-usage.ts';
import { noteRetrievalForTurn } from './contextUsageBridge';
import { useCopilotAgentLoop } from './copilotLoopSetting';
import {
	effectivePreRetrievalBudget,
	labelPreRetrievalBlock,
	PRE_RETRIEVAL_TIMEOUT_MS,
	PreRetrievalCache,
	preRetrievalKey,
	preRetrievalLabelTokens,
	retrievalQuery,
	shouldPreRetrieve,
} from './preRetrieval';
import { activeEditorPaths, outlineFor, SourceLines } from './retrievalSources';
import { teenvaPreRetrievalTokens } from './teenvaSettings';
import { ensureWorkspaceCodeIndex, queryWithRemoteMerge, workspaceIndexRevision } from './workspaceSearchIndex';

const cache = new PreRetrievalCache();
/** Hits pulled from the index before packing. The packer keeps what fits the budget. */
const PRE_RETRIEVAL_HITS = 16;

/**
 * The `Relevant code (retrieved from the index)` block for one agent turn, or an empty string.
 *
 * Searches the index with the user's own message (not the model's grep query) and packs the best hits into a
 * token budget. Works with every model and with no backend, network or embedding service: it uses whichever lanes
 * the local index has. Never blocks the turn: a hard wait limit, then a silent skip; the work keeps running, so
 * the next prompt render in the same turn finds it ready.
 */
export async function teenvaPreRetrievalText(root: string | undefined, instruction: string | undefined, modelMaxPromptTokens?: number, onLate?: (pending: Promise<string>) => void): Promise<string> {
	try {
		if (!root || !instruction || !useCopilotAgentLoop()) {
			return '';
		}
		const budget = effectivePreRetrievalBudget(teenvaPreRetrievalTokens(), modelMaxPromptTokens);
		if (budget === 0) {
			return '';
		}
		const revision = workspaceIndexRevision(root);
		// No built index yet: start the build in the background and skip this render. A later round of the same
		// turn (every tool round re-renders the prompt) or the next turn finds it ready.
		if (!revision) {
			if (onLate) {
				onLate(retrieveBlock(root, instruction, budget).catch(() => ''));
				return '';
			}
			void ensureWorkspaceCodeIndex(root).catch(() => undefined);
			return '';
		}
		const key = preRetrievalKey(root, instruction, revision, budget);
		return await cache.get(key, () => retrieveBlock(root, instruction, budget), PRE_RETRIEVAL_TIMEOUT_MS, onLate);
	} catch {
		return '';
	}
}

async function retrieveBlock(root: string, instruction: string, budget: number): Promise<string> {
	const index = await ensureWorkspaceCodeIndex(root);
	const decision = shouldPreRetrieve(instruction, index.fileCount());
	if (!decision.run) {
		return '';
	}
	const query = retrievalQuery(instruction);
	const activePaths = activeEditorPaths(root);
	const result = await queryWithRemoteMerge(root, index, query, PRE_RETRIEVAL_HITS, () => index.queryAsync(query, PRE_RETRIEVAL_HITS, { activePaths }), activePaths);
	const hits: readonly CodeIndexHit[] = result.hits;
	if (hits.length === 0) {
		return '';
	}
	const sources = new SourceLines(root);
	await sources.load(hits.map(hit => hit.path));
	const packed = packContext(hits, {
		tokenBudget: Math.max(0, budget - preRetrievalLabelTokens()),
		readSpan: sources.readSpan,
		outline: outlineFor(index),
	});
	if (contextUsageEnabled()) {
		const queryId = (result as { queryId?: unknown }).queryId;
		noteRetrievalForTurn(root, {
			queryId: typeof queryId === 'string' && queryId ? queryId : `local:${Date.now().toString(36)}`,
			query,
			hits: packed.snippets.map(snippet => ({ path: snippet.path, text: snippet.text })),
			promptTokens: packed.tokens,
		});
	}
	return labelPreRetrievalBlock(packed.text);
}
