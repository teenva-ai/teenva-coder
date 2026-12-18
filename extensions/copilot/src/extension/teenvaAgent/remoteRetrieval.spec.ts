/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { CodeIndexHit, CodeIndexStore } from '../../../../../teenva-agent/src/index.ts';

const state: { apiKey: string | undefined; rerankMs: number | undefined } = { apiKey: 'test-key', rerankMs: undefined };

vi.mock('vscode', async importOriginal => {
	const actual = await importOriginal<typeof import('vscode')>();
	const overrides = {
		...actual,
		workspace: {
			getConfiguration: () => ({
				get: (key: string) => key === 'teenva.agent.remoteRerankMs' ? state.rerankMs : undefined,
			}),
		},
		commands: {
			registerCommand: () => ({ dispose() { } }),
			executeCommand: async () => state.apiKey ? { url: 'https://example.invalid/api/v1/chat/completions', apiKey: state.apiKey } : undefined,
		},
	} as Record<string, unknown>;
	return new Proxy(overrides, {
		has: () => true,
		get: (target, key) => target[key as string],
	});
});

import {
	augmentWithRemote,
	mirrorInSync,
	queueCodeIndexSync,
	reconcileCodeIndex,
	remoteBudgetMs,
	remoteCapabilities,
	rerankCodeIndexRemote,
	resetCodeIndexSyncForTests,
	startRemoteQuery,
	takeRemoteStats,
} from './codeIndexSync';

const ROOT = '/home/dev/app';

function hit(path: string, startLine: number, extra: Partial<CodeIndexHit> = {}): CodeIndexHit {
	return { path, symbol: `s${startLine}`, startLine, text: `local ${path}:${startLine}`, lane: 'fts', score: 0.02, ...extra };
}

interface Call { url: string; body: Record<string, unknown> }

function stubFetch(handler: (call: Call, signal: AbortSignal | undefined) => Promise<Response> | Response) {
	const calls: Call[] = [];
	const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
		const call: Call = { url: String(url), body: init?.body ? JSON.parse(String(init.body)) : {} };
		calls.push(call);
		return handler(call, init?.signal ?? undefined);
	});
	vi.stubGlobal('fetch', fn);
	return calls;
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const hang = (signal: AbortSignal | undefined) => new Promise<Response>((_, reject) => {
	signal?.addEventListener('abort', () => reject(new Error('AbortError')));
});

async function markInSync(): Promise<void> {
	stubFetch(() => json({ files: [{ path: 'a.ts', content_hash: 'h1' }], next_offset: null }));
	const store = { fileHashes: () => new Map([['a.ts', 'h1']]), exportFile: () => undefined } as unknown as CodeIndexStore;
	const result = await reconcileCodeIndex(ROOT, store);
	expect(result).toEqual({ queued: 0, removed: 0, reachable: true });
}

beforeEach(() => {
	state.apiKey = 'test-key';
	state.rerankMs = undefined;
	resetCodeIndexSyncForTests();
	delete process.env.TEENVA_CODER_REMOTE_RERANK;
	delete process.env.TEENVA_CODER_REMOTE_RERANK_MS;
	delete process.env.TEENVA_CODER_REMOTE_AUGMENT;
});

afterEach(() => {
	resetCodeIndexSyncForTests();
	vi.unstubAllGlobals();
});

describe('remote rerank, default on with a budget (3.9.F3)', () => {
	const hits = [hit('a.ts', 1), hit('b.ts', 2), hit('c.ts', 3)];

	test('the budget defaults to 700 ms and follows the setting and the env', () => {
		expect(remoteBudgetMs()).toBe(700);
		state.rerankMs = 250;
		expect(remoteBudgetMs()).toBe(250);
		state.rerankMs = 0;
		expect(remoteBudgetMs()).toBe(0);
		state.rerankMs = 900;
		process.env.TEENVA_CODER_REMOTE_RERANK = '0';
		expect(remoteBudgetMs()).toBe(0);
	});

	test('runs without any opt-in, reorders, keeps local text and records that it was used', async () => {
		const calls = stubFetch(() => json({ hits: [{ path: 'c.ts', symbol: 's3', start_line: 3, lane: 'fts', score: 9 }, { path: 'a.ts', symbol: 's1', start_line: 1, lane: 'fts', score: 5 }] }));
		const result = await rerankCodeIndexRemote(ROOT, 'q', hits);
		expect(result?.map(item => item.path)).toEqual(['c.ts', 'a.ts']);
		expect(result?.[0].text).toBe('local c.ts:3');
		expect(calls).toHaveLength(1);
		expect(calls[0].url).toMatch(/\/agent-tools\/code-index\/rerank$/);
		const stats = takeRemoteStats().rerank;
		expect(stats?.used).toBe(true);
		expect(stats?.outcome).toBe('ok');
		expect(stats?.ms).toBeGreaterThanOrEqual(0);
	});

	test('is skipped when the user sets 0 or the env says false, and never calls the network', async () => {
		const calls = stubFetch(() => json({ hits: [] }));
		state.rerankMs = 0;
		expect(await rerankCodeIndexRemote(ROOT, 'q', hits)).toBeUndefined();
		state.rerankMs = undefined;
		process.env.TEENVA_CODER_REMOTE_RERANK = 'false';
		expect(await rerankCodeIndexRemote(ROOT, 'q', hits)).toBeUndefined();
		expect(calls).toHaveLength(0);
	});

	test('signed out: local order, no request', async () => {
		state.apiKey = undefined;
		const calls = stubFetch(() => json({ hits: [] }));
		expect(await rerankCodeIndexRemote(ROOT, 'q', hits)).toBeUndefined();
		expect(calls).toHaveLength(0);
		expect(takeRemoteStats().rerank?.outcome).toBe('signed-out');
	});

	test('a slow server is cut off at the budget and the local order is kept', async () => {
		stubFetch((_, signal) => hang(signal));
		const started = Date.now();
		const result = await rerankCodeIndexRemote(ROOT, 'q', hits, 12, 60);
		expect(result).toBeUndefined();
		expect(Date.now() - started).toBeLessThan(500);
		expect(takeRemoteStats().rerank).toMatchObject({ used: false, outcome: 'timeout' });
	});

	test('3 consecutive failures open the breaker: the 4th call does not touch the network', async () => {
		const calls = stubFetch(() => new Response('nope', { status: 500 }));
		for (let index = 0; index < 3; index++) {
			expect(await rerankCodeIndexRemote(ROOT, 'q', hits)).toBeUndefined();
		}
		expect(calls).toHaveLength(3);
		expect(await rerankCodeIndexRemote(ROOT, 'q', hits)).toBeUndefined();
		expect(calls).toHaveLength(3);
		expect(takeRemoteStats().rerank?.outcome).toBe('breaker-open');
	});
});

describe('backend augmentation (3.17.F5)', () => {
	const local = [hit('a.ts', 1), hit('b.ts', 2)];

	test('stays local-only until the mirror is in sync, and does not call the server', async () => {
		const calls = stubFetch(() => json({ hits: [] }));
		const result = await augmentWithRemote(ROOT, 'q', local);
		expect(result.hits).toEqual(local);
		expect(result.used).toBe(false);
		expect(result.status).toBe('not-synced');
		expect(calls).toHaveLength(0);
	});

	test('a queued local change makes the mirror stale again, so local results are not overridden', async () => {
		await markInSync();
		expect(mirrorInSync(ROOT)).toBe(true);
		queueCodeIndexSync(ROOT, [{ path: 'a.ts', contentHash: 'h2', changed: true, symbols: [], chunks: [], imports: [], refs: [] }]);
		expect(mirrorInSync(ROOT)).toBe(false);
		const calls = stubFetch(() => json({ hits: [{ path: 'z.ts', symbol: 'z', start_line: 1, lane: 'neural' }] }));
		const result = await augmentWithRemote(ROOT, 'q', local);
		expect(result.hits).toEqual(local);
		expect(calls).toHaveLength(0);
	});

	test('merges server hits, sends the new request fields, fills text locally and reads classification', async () => {
		await markInSync();
		const calls = stubFetch(() => json({
			hits: [
				{ path: 'z.ts', symbol: 'zeta', start_line: 7, end_line: 30, lane: 'neural', score: 0.8 },
				{ path: 'a.ts', symbol: 's1', start_line: 1, lane: 'neural', text: 'SERVER A' },
			],
			classification: { class: 'concept', weights: { neural: 2 } },
			capabilities: { neural: true, rerank_model: 'qwen3-reranker' },
			lanes_used: ['neural', 'fts'],
		}));
		const result = await augmentWithRemote(ROOT, 'how does login work', local, {
			activePaths: ['src/login.ts'],
			fillText: item => item.path === 'z.ts' ? 'text from the local index' : undefined,
		});
		expect(calls).toHaveLength(1);
		expect(calls[0].url).toMatch(/\/agent-tools\/code-index\/query$/);
		expect(calls[0].body).toMatchObject({ query: 'how does login work', expand: true, context_tokens: 0, active_paths: ['src/login.ts'] });
		expect(result.used).toBe(true);
		expect(result.remoteOnly).toBe(1);
		const a = result.hits.find(item => item.path === 'a.ts')!;
		expect(a.text).toBe('local a.ts:1');
		const z = result.hits.find(item => item.path === 'z.ts')!;
		expect(z.text).toBe('text from the local index');
		expect(z.reason).toBe('backend neural');
		expect(result.classification?.class).toBe('concept');
		expect(remoteCapabilities()?.rerank_model).toBe('qwen3-reranker');
		expect(takeRemoteStats().augment).toMatchObject({ used: true, outcome: 'ok', remoteOnly: 1 });
	});

	test('an older server that sends no classification or capabilities still works', async () => {
		await markInSync();
		stubFetch(() => json({ hits: [{ path: 'q.ts', symbol: 'q', start_line: 2, lane: 'fts' }] }));
		const result = await augmentWithRemote(ROOT, 'q', local);
		expect(result.used).toBe(true);
		expect(result.classification).toBeUndefined();
		expect(remoteCapabilities()).toBeUndefined();
	});

	test('runs in parallel with the local query when started early', async () => {
		await markInSync();
		let release: (() => void) | undefined;
		stubFetch(async () => {
			await new Promise<void>(resolve => { release = resolve; });
			return json({ hits: [{ path: 'p.ts', symbol: 'p', start_line: 1, lane: 'neural' }] });
		});
		const pending = startRemoteQuery(ROOT, 'q', { budgetMs: 2_000 });
		// "local query" happens meanwhile
		await new Promise(resolve => setTimeout(resolve, 20));
		release?.();
		const result = await augmentWithRemote(ROOT, 'q', local, { pending });
		expect(result.hits.some(item => item.path === 'p.ts')).toBe(true);
	});

	test('a server slower than the budget never delays or changes the local answer', async () => {
		await markInSync();
		state.rerankMs = 80;
		stubFetch((_, signal) => hang(signal));
		const started = Date.now();
		const result = await augmentWithRemote(ROOT, 'q', local);
		expect(Date.now() - started).toBeLessThan(600);
		expect(result.hits).toEqual(local);
		expect(result.used).toBe(false);
		expect(result.status).toBe('timeout');
	});

	test('server errors and garbage bodies fall back to local and trip the breaker after 3', async () => {
		await markInSync();
		const calls = stubFetch(() => new Response('<html>bad gateway</html>', { status: 200 }));
		for (let index = 0; index < 3; index++) {
			const result = await augmentWithRemote(ROOT, 'q', local);
			expect(result.hits).toEqual(local);
			expect(result.status).toBe('error');
		}
		expect(calls).toHaveLength(3);
		const fourth = await augmentWithRemote(ROOT, 'q', local);
		expect(fourth.status).toBe('breaker-open');
		expect(calls).toHaveLength(3);
	});

	test('setting 0 or TEENVA_CODER_REMOTE_AUGMENT=0 switches the merge off', async () => {
		await markInSync();
		const calls = stubFetch(() => json({ hits: [{ path: 'z.ts', symbol: 'z', start_line: 1, lane: 'neural' }] }));
		state.rerankMs = 0;
		expect((await augmentWithRemote(ROOT, 'q', local)).status).toBe('disabled');
		state.rerankMs = undefined;
		process.env.TEENVA_CODER_REMOTE_AUGMENT = '0';
		expect((await augmentWithRemote(ROOT, 'q', local)).status).toBe('disabled');
		expect(calls).toHaveLength(0);
	});
});
