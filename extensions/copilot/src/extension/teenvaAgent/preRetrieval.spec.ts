/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, test } from 'vitest';
import { packContext } from '../../../../../teenva-agent/src/code-index/context-pack.ts';
import type { CodeIndexHit } from '../../../../../teenva-agent/src/code-index/store.ts';
import {
	effectivePreRetrievalBudget,
	formatHitsWithSnippets,
	labelPreRetrievalBlock,
	normalizeExploreInput,
	normalizePreRetrievalTokens,
	PRE_RETRIEVAL_HEADER,
	PreRetrievalCache,
	preRetrievalKey,
	preRetrievalLabelTokens,
	retrievalQuery,
	shouldPreRetrieve,
} from './preRetrieval';

function hit(path: string, startLine: number, extra: Partial<CodeIndexHit> = {}): CodeIndexHit {
	return { path, symbol: 'sym', startLine, text: 'sym', lane: 'symbol', score: 1, ...extra };
}

describe('pre-retrieval settings', () => {
	test('default, off, and clamped values', () => {
		expect(normalizePreRetrievalTokens(undefined)).toBe(6000);
		expect(normalizePreRetrievalTokens('x')).toBe(6000);
		expect(normalizePreRetrievalTokens(0)).toBe(0);
		expect(normalizePreRetrievalTokens(-5)).toBe(0);
		expect(normalizePreRetrievalTokens(3000.9)).toBe(3000);
		expect(normalizePreRetrievalTokens(10_000_000)).toBe(20_000);
	});

	test('the budget is capped to a share of the model window (leaving the turn floor) and turns off when it would be useless', () => {
		expect(effectivePreRetrievalBudget(6000)).toBe(6000);
		expect(effectivePreRetrievalBudget(6000, 128_000)).toBe(6000);
		// 16k share is 2400; MIN_TURN_FLOOR (80) is reserved for per-turn knowledge rules.
		expect(effectivePreRetrievalBudget(6000, 16_000)).toBe(2320);
		expect(effectivePreRetrievalBudget(6000, 2_000)).toBe(0);
		expect(effectivePreRetrievalBudget(0, 128_000)).toBe(0);
		// 8k share 1228 − 80 floor = 1148 still usable for pre-retrieval.
		expect(effectivePreRetrievalBudget(6000, 8_192)).toBe(1_148);
	});
});

describe('shouldPreRetrieve', () => {
	test('skips when there is no index', () => {
		expect(shouldPreRetrieve('where is the session token refreshed', 0)).toEqual({ run: false, reason: 'index-empty' });
	});

	test('skips short messages, chit-chat and slash commands', () => {
		expect(shouldPreRetrieve('fix it', 100).run).toBe(false);
		expect(shouldPreRetrieve('ok continue please', 100)).toEqual({ run: false, reason: 'chit-chat' });
		expect(shouldPreRetrieve('thanks, looks good', 100)).toEqual({ run: false, reason: 'chit-chat' });
		expect(shouldPreRetrieve('/clear the chat history', 100)).toEqual({ run: false, reason: 'slash-command' });
	});

	test('skips a message with nothing to search for', () => {
		expect(shouldPreRetrieve('can you please do that for me now', 100)).toEqual({ run: false, reason: 'no-signal' });
	});

	test('runs for a task with content words, a symbol, or a path', () => {
		expect(shouldPreRetrieve('how does the login redirect work', 100).run).toBe(true);
		expect(shouldPreRetrieve('why does parseConfig return undefined', 100)).toEqual({ run: true, reason: 'symbol' });
		expect(shouldPreRetrieve('look at src/auth/session.ts', 100).run).toBe(true);
		expect(shouldPreRetrieve('a.ts?', 100).run).toBe(true);
	});

	test('an acknowledgement that names a symbol is still a task', () => {
		expect(shouldPreRetrieve('ok now rename parseConfig', 100).run).toBe(true);
	});
});

describe('query and cache key', () => {
	test('the query is whitespace-normalised and bounded', () => {
		expect(retrievalQuery('  fix\n the   bug  ')).toBe('fix the bug');
		expect(retrievalQuery('x'.repeat(5000)).length).toBe(1200);
	});

	test('key changes with instruction, revision and budget, not with whitespace', () => {
		const base = preRetrievalKey('/w', 'fix the login bug', 'r1', 6000);
		expect(preRetrievalKey('/w', 'fix  the login   bug', 'r1', 6000)).toBe(base);
		expect(preRetrievalKey('/w', 'fix the login bug', 'r2', 6000)).not.toBe(base);
		expect(preRetrievalKey('/w', 'fix the login bug', 'r1', 3000)).not.toBe(base);
		expect(preRetrievalKey('/w', 'fix the logout bug', 'r1', 6000)).not.toBe(base);
	});
});

describe('block label', () => {
	test('is labelled, and empty input injects nothing', () => {
		expect(labelPreRetrievalBlock('  ')).toBe('');
		const block = labelPreRetrievalBlock('### a.ts\n1| x');
		expect(block.startsWith(`# ${PRE_RETRIEVAL_HEADER}`)).toBe(true);
		expect(block).toContain('### a.ts');
	});

	test('label cost plus packed text stays inside the budget', () => {
		const lines = Array.from({ length: 400 }, (_, index) => `const value${index} = compute(${index});`);
		const budget = 800;
		const packed = packContext([hit('a.ts', 1, { endLine: 400 })], {
			tokenBudget: budget - preRetrievalLabelTokens(),
			readSpan: (_path, start, end) => lines.slice(start - 1, end).join('\n'),
		});
		const block = labelPreRetrievalBlock(packed.text);
		expect(Math.ceil(block.length / 3.5)).toBeLessThanOrEqual(budget);
	});
});

describe('PreRetrievalCache', () => {
	test('a retry with the same key does not recompute', async () => {
		const cache = new PreRetrievalCache();
		let calls = 0;
		const compute = async () => {
			calls++;
			return 'block';
		};
		expect(await cache.get('k', compute, 100)).toBe('block');
		expect(await cache.get('k', compute, 100)).toBe('block');
		expect(calls).toBe(1);
		await cache.get('other', compute, 100);
		expect(calls).toBe(2);
	});

	test('a slow computation is skipped silently, then served from the same run on the next call', async () => {
		const cache = new PreRetrievalCache();
		let calls = 0;
		let release: (value: string) => void = () => undefined;
		const compute = () => {
			calls++;
			return new Promise<string>(resolve => {
				release = resolve;
			});
		};
		const started = Date.now();
		expect(await cache.get('slow', compute, 20)).toBe('');
		expect(Date.now() - started).toBeLessThan(500);
		release('late block');
		await new Promise(resolve => setTimeout(resolve, 5));
		expect(await cache.get('slow', compute, 20)).toBe('late block');
		expect(calls).toBe(1);
	});

	test('a failure yields an empty block and is not retried within the lifetime of the entry', async () => {
		const cache = new PreRetrievalCache();
		let calls = 0;
		const compute = async () => {
			calls++;
			throw new Error('boom');
		};
		expect(await cache.get('bad', compute, 100)).toBe('');
		expect(await cache.get('bad', compute, 100)).toBe('');
		expect(calls).toBe(1);
	});

	test('entries expire and the oldest are evicted', async () => {
		let now = 0;
		const cache = new PreRetrievalCache(2, 1000, () => now);
		let calls = 0;
		const compute = async () => `v${++calls}`;
		await cache.get('a', compute, 100);
		now = 2000;
		await cache.get('a', compute, 100);
		expect(calls).toBe(2);
		await cache.get('b', compute, 100);
		await cache.get('c', compute, 100);
		expect(cache.size()).toBeLessThanOrEqual(2);
	});
});

describe('formatHitsWithSnippets', () => {
	const hits = [
		hit('a.ts', 10, { lane: 'fts', symbol: 'alpha', text: 'function alpha() {\n  return 1;\n}' }),
		hit('b.ts', 4, { lane: 'symbol', symbol: 'beta', text: 'function beta' }),
		hit('c.ts', 1, { lane: 'graph', symbol: './c', text: 'imported by a.ts' }),
		hit('d.ts', 7, { lane: 'fts', symbol: 'delta', text: 'one liner' }),
	];

	test('keeps the location line for every hit and adds a snippet under the top few', () => {
		const text = formatHitsWithSnippets('Search: fts.', hits, {
			snippetFor: candidate => candidate.path === 'b.ts' ? 'function beta() {\n  return 2;\n}\nmore' : undefined,
			maxLines: 3,
		});
		const lines = text.split('\n');
		expect(lines[0]).toBe('Search: fts.');
		expect(lines).toContain('a.ts:10: [fts] alpha');
		expect(lines).toContain('    function alpha() {');
		expect(lines).toContain('b.ts:4: [symbol] beta');
		expect(lines).toContain('    function beta() {');
		expect(lines).not.toContain('    more');
		expect(lines).toContain('c.ts:1: [graph] ./c');
	});

	test('only the top `count` hits get a snippet', () => {
		const many = Array.from({ length: 6 }, (_, index) => hit(`f${index}.ts`, 1, { lane: 'fts', symbol: `s${index}`, text: `function s${index}() {\n}` }));
		const text = formatHitsWithSnippets('n', many, { count: 2 });
		expect(text.split('\n').filter(line => line.startsWith('    '))).toHaveLength(4);
	});

	test('without a snippet source the output is the old location-only format', () => {
		const text = formatHitsWithSnippets('n', [hit('x.ts', 3, { lane: 'path', symbol: 'x.ts', text: 'x.ts' })]);
		expect(text).toBe('n\nx.ts:3: [path] x.ts');
	});
});

describe('normalizeExploreInput', () => {
	test('bounds the question and keeps only well-formed symbol names', () => {
		const result = normalizeExploreInput({ question: '  where   is it  ', follow: ['parseConfig', 'Foo.bar', 'not a symbol', 42, 'parseConfig', '../etc'] });
		expect(result.question).toBe('where is it');
		expect(result.follow).toEqual(['parseConfig', 'Foo.bar']);
		expect(normalizeExploreInput({ follow: Array.from({ length: 20 }, (_, index) => `sym${index}`) }).follow).toHaveLength(6);
		expect(normalizeExploreInput({}).question).toBe('');
	});
});
