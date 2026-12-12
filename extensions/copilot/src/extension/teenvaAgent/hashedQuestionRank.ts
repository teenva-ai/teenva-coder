/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { rankChunks, resolveSearchKind, type SearchIndex } from '../../../../../teenva-agent/src/search-index.ts';

const QUESTION_START = /^(where|how|what|why)\b/i;

/** A question ends with `?` or starts with where, how, what, or why. */
export function isHashedSearchQuestion(query: string): boolean {
	const text = query.trim();
	return text.endsWith('?') || QUESTION_START.test(text);
}

/**
 * Hashed rank for a question when `resolveSearchKind` says the stored index is
 * trustworthy (`teenva-hash-v1` and a vector on every chunk). A literal query,
 * an untrusted index, or a question with no shared term returns undefined so the
 * caller stays on lexical search. This does not call a model or a GPU.
 */
export function formatHashedQuestionHits(query: string, index: SearchIndex | undefined): string | undefined {
	if (!isHashedSearchQuestion(query)) {
		return undefined;
	}
	const decision = resolveSearchKind({ query, index });
	if (decision.kind !== 'semantic' || !index) {
		return undefined;
	}
	const hits = rankChunks(query, index.chunks);
	if (hits.length === 0) {
		return undefined;
	}
	const lines = hits.map(chunk => `${chunk.path}:${chunk.startLine}: ${chunk.symbol}`);
	return `${decision.note}\n${lines.join('\n')}`;
}
