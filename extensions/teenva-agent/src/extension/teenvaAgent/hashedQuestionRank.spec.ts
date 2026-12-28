/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, test } from 'vitest';
import { chunkSource, LOCAL_EMBEDDER, parseStoredIndex, searchIndexFromStored, trustedIndex, type SearchIndex } from '../../../../../teenva-agent/src/search-index.ts';
import { formatHashedQuestionHits, isHashedSearchQuestion } from './hashedQuestionRank';

const source = 'export function openDatabase() {\n  return pool.connect()\n}\n';

describe('hashed question rank', () => {
	test('treats a question as eligible and a literal query as lexical', () => {
		expect(isHashedSearchQuestion('where do we open the database?')).toBe(true);
		expect(isHashedSearchQuestion('how is the pool opened')).toBe(true);
		expect(isHashedSearchQuestion('openDatabase')).toBe(false);
	});

	test('ranks a trustworthy index for a question that shares a term', () => {
		const index = trustedIndex(chunkSource('src/db.ts', source));
		const text = formatHashedQuestionHits('where do we open the database?', index);
		expect(text?.startsWith('Search: semantic.')).toBe(true);
		expect(text).toContain('src/db.ts:1: openDatabase');
	});

	test('stays lexical when the question shares no term', () => {
		const index = trustedIndex(chunkSource('src/db.ts', source));
		expect(formatHashedQuestionHits('where is the flux capacitor?', index)).toBeUndefined();
	});

	test('stays lexical for a literal query even when the index is trustworthy', () => {
		const index = trustedIndex(chunkSource('src/db.ts', source));
		expect(formatHashedQuestionHits('openDatabase', index)).toBeUndefined();
	});

	test('stays lexical when the embedder is not teenva-hash-v1', () => {
		const index = searchIndexFromStored(parseStoredIndex('{"embedder":"other","files":{}}'));
		expect(formatHashedQuestionHits('where do we open the database?', index)).toBeUndefined();
	});

	test('stays lexical when a chunk is missing a full vector', () => {
		const index: SearchIndex = {
			trustworthy: true,
			embedder: LOCAL_EMBEDDER,
			chunks: [{ path: 'src/db.ts', symbol: 'openDatabase', startLine: 1, text: source, vector: [1] }],
		};
		expect(formatHashedQuestionHits('where do we open the database?', index)).toBeUndefined();
	});
});
