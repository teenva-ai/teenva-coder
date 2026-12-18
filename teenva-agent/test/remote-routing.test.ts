import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	CircuitBreaker,
	DEFAULT_REMOTE_BUDGET_MS,
	MAX_REMOTE_BUDGET_MS,
	isMirrorInSync,
	mergeRemoteHits,
	parseRemoteQueryResponse,
	remoteAugmentEnabled,
	resolveRemoteBudgetMs,
	runWithBudget,
	type MirrorState,
} from '../src/code-index/remote-routing.ts';
import type { CodeIndexHit } from '../src/code-index/store.ts';

function hit(path: string, startLine: number, extra: Partial<CodeIndexHit> = {}): CodeIndexHit {
	return { path, symbol: `sym${startLine}`, startLine, text: `local text ${path}:${startLine}`, lane: 'fts', score: 0.01, ...extra };
}

describe('remote budget (3.9.F3)', () => {
	it('defaults to 700 ms and is on without any env', () => {
		assert.equal(DEFAULT_REMOTE_BUDGET_MS, 700);
		assert.equal(resolveRemoteBudgetMs({ env: {} }), 700);
		assert.equal(resolveRemoteBudgetMs({ setting: undefined, env: {} }), 700);
	});

	it('the setting overrides the default and 0 opts out', () => {
		assert.equal(resolveRemoteBudgetMs({ setting: 350, env: {} }), 350);
		assert.equal(resolveRemoteBudgetMs({ setting: 0, env: {} }), 0);
		assert.equal(resolveRemoteBudgetMs({ setting: -5, env: {} }), 0);
		assert.equal(resolveRemoteBudgetMs({ setting: 999_999, env: {} }), MAX_REMOTE_BUDGET_MS);
		assert.equal(resolveRemoteBudgetMs({ setting: Number.NaN, env: {} }), 700);
	});

	it('env 0/false opts out whatever the setting says; an ms env overrides the setting', () => {
		for (const off of ['0', 'false', 'FALSE', 'off', 'no']) {
			assert.equal(resolveRemoteBudgetMs({ setting: 900, env: { TEENVA_CODER_REMOTE_RERANK: off } }), 0, off);
		}
		assert.equal(resolveRemoteBudgetMs({ setting: 900, env: { TEENVA_CODER_REMOTE_RERANK_MS: '250' } }), 250);
		assert.equal(resolveRemoteBudgetMs({ setting: 900, env: { TEENVA_CODER_REMOTE_RERANK_MS: 'x' } }), 900);
		// The old opt-in value still works, and forces the default over a setting of 0.
		assert.equal(resolveRemoteBudgetMs({ setting: 0, env: { TEENVA_CODER_REMOTE_RERANK: '1' } }), 700);
		assert.equal(resolveRemoteBudgetMs({ setting: 400, env: { TEENVA_CODER_REMOTE_RERANK: 'true' } }), 400);
	});

	it('merge can be switched off on its own', () => {
		assert.equal(remoteAugmentEnabled({}), true);
		assert.equal(remoteAugmentEnabled({ TEENVA_CODER_REMOTE_AUGMENT: '0' }), false);
		assert.equal(remoteAugmentEnabled({ TEENVA_CODER_REMOTE_AUGMENT: 'false' }), false);
	});
});

describe('circuit breaker (3.9.F3)', () => {
	it('opens after 3 consecutive failures for 5 minutes, then allows a retry', () => {
		let now = 1_000;
		const breaker = new CircuitBreaker({ now: () => now });
		assert.equal(breaker.canAttempt(), true);
		breaker.recordFailure();
		breaker.recordFailure();
		assert.equal(breaker.canAttempt(), true, 'two failures keep it closed');
		breaker.recordFailure();
		assert.equal(breaker.canAttempt(), false);
		assert.equal(breaker.isOpen, true);
		now += 4 * 60_000;
		assert.equal(breaker.canAttempt(), false, 'still open after 4 minutes');
		now += 60_000;
		assert.equal(breaker.canAttempt(), true, 'closed again after 5 minutes');
		// One more failure re-opens it at once.
		breaker.recordFailure();
		assert.equal(breaker.canAttempt(), false);
	});

	it('a success resets the count', () => {
		const breaker = new CircuitBreaker({ now: () => 0 });
		breaker.recordFailure();
		breaker.recordFailure();
		breaker.recordSuccess();
		breaker.recordFailure();
		breaker.recordFailure();
		assert.equal(breaker.canAttempt(), true);
		assert.equal(breaker.consecutiveFailures, 2);
	});
});

describe('runWithBudget', () => {
	it('returns the value when the call is fast', async () => {
		const result = await runWithBudget(200, async () => 42);
		assert.equal(result.ok, true);
		assert.equal(result.value, 42);
		assert.equal(result.timedOut, false);
	});

	it('stops waiting at the deadline even if the call ignores the signal, and aborts it', async () => {
		let aborted = false;
		const started = Date.now();
		const result = await runWithBudget(40, signal => new Promise<string>(resolve => {
			signal.addEventListener('abort', () => { aborted = true; });
			setTimeout(() => resolve('late'), 400);
		}));
		assert.equal(result.ok, false);
		assert.equal(result.timedOut, true);
		assert.ok(Date.now() - started < 300, 'did not wait for the slow call');
		assert.equal(aborted, true);
	});

	it('never throws: a rejection becomes ok=false, and an abort error counts as a timeout', async () => {
		const failed = await runWithBudget(100, async () => { throw new Error('boom'); });
		assert.equal(failed.ok, false);
		assert.equal(failed.timedOut, false);
		const aborted = await runWithBudget(30, signal => new Promise((_, reject) => {
			signal.addEventListener('abort', () => reject(new Error('AbortError')));
		}));
		assert.equal(aborted.ok, false);
		assert.equal(aborted.timedOut, true);
	});
});

describe('mirror sync gate (3.17.F5)', () => {
	const synced: MirrorState = {
		root: '/w',
		pendingRoot: '/w',
		pendingFiles: 0,
		pendingDeletes: 0,
		flushing: false,
		lastFlushFailed: false,
		reconciledRoot: '/w',
		reconcileReachable: true,
	};

	it('trusts the mirror only after a reconcile with an empty queue and no failed upload', () => {
		assert.equal(isMirrorInSync(synced), true);
		assert.equal(isMirrorInSync({ ...synced, reconciledRoot: undefined }), false);
		assert.equal(isMirrorInSync({ ...synced, reconciledRoot: '/other' }), false);
		assert.equal(isMirrorInSync({ ...synced, reconcileReachable: false }), false);
		assert.equal(isMirrorInSync({ ...synced, pendingFiles: 1 }), false);
		assert.equal(isMirrorInSync({ ...synced, pendingDeletes: 2 }), false);
		assert.equal(isMirrorInSync({ ...synced, flushing: true }), false);
		assert.equal(isMirrorInSync({ ...synced, lastFlushFailed: true }), false);
	});
});

describe('remote hit merge (3.17.F5)', () => {
	it('with no server hits the local list is returned unchanged', () => {
		const local = [hit('a.ts', 1), hit('b.ts', 2)];
		const merged = mergeRemoteHits(local, [], { limit: 12 });
		assert.deepEqual(merged.hits, local);
		assert.equal(merged.remoteOnly, 0);
	});

	it('dedupes by path and start line, keeps the local text, and ranks shared hits first', () => {
		const local = [hit('a.ts', 1), hit('b.ts', 2)];
		const remote = [
			hit('b.ts', 2, { text: 'SERVER TEXT', lane: 'neural', score: 0.9 }),
			hit('c.ts', 3, { text: '', lane: 'neural' }),
			hit('a.ts', 1, { text: 'SERVER A', lane: 'symbol' }),
		];
		const merged = mergeRemoteHits(local, remote, { limit: 12 });
		const keys = merged.hits.map(item => `${item.path}:${item.startLine}`);
		assert.equal(new Set(keys).size, keys.length, 'no duplicates');
		assert.deepEqual(keys.slice(0, 2).sort(), ['a.ts:1', 'b.ts:2']);
		const b = merged.hits.find(item => item.path === 'b.ts')!;
		assert.equal(b.text, 'local text b.ts:2');
		assert.equal(b.lane, 'fts', 'the local hit keeps its lane');
		assert.equal(merged.shared, 2);
		assert.equal(merged.remoteOnly, 1);
	});

	it('gives a server-only hit text from the local index and a reason', () => {
		const fills: string[] = [];
		const merged = mergeRemoteHits([hit('a.ts', 1)], [hit('z.ts', 9, { text: '', lane: 'neural' })], {
			limit: 12,
			fillText: item => {
				fills.push(`${item.path}:${item.startLine}`);
				return 'filled from the local index';
			},
		});
		const z = merged.hits.find(item => item.path === 'z.ts')!;
		assert.equal(z.text, 'filled from the local index');
		assert.equal(z.reason, 'backend neural');
		assert.deepEqual(fills, ['z.ts:9']);
	});

	it('keeps a server reason, and fills a local hit that has no text from the server', () => {
		const merged = mergeRemoteHits(
			[hit('a.ts', 1, { text: '' })],
			[hit('a.ts', 1, { text: 'from server', endLine: 20 }), hit('r.ts', 5, { reason: 'imports a.ts' })],
			{ limit: 12 },
		);
		assert.equal(merged.hits.find(item => item.path === 'a.ts')!.text, 'from server');
		assert.equal(merged.hits.find(item => item.path === 'a.ts')!.endLine, 20);
		assert.equal(merged.hits.find(item => item.path === 'r.ts')!.reason, 'imports a.ts');
	});

	it('ties go to the local hit, the limit applies, and the local order is the floor', () => {
		const local = [hit('l1.ts', 1), hit('l2.ts', 1), hit('l3.ts', 1)];
		const remote = [hit('r1.ts', 1), hit('r2.ts', 1)];
		const merged = mergeRemoteHits(local, remote, { limit: 4 });
		assert.equal(merged.hits.length, 4);
		assert.equal(merged.hits[0].path, 'l1.ts');
		assert.equal(merged.hits[1].path, 'r1.ts');
		// the weaker local list order is never reversed
		const localOrder = merged.hits.filter(item => item.path.startsWith('l')).map(item => item.path);
		assert.deepEqual(localOrder, [...localOrder].sort());
	});

	it('is stable when the server repeats a hit', () => {
		const merged = mergeRemoteHits([], [hit('a.ts', 1), hit('a.ts', 1), hit('b.ts', 2)], { limit: 12 });
		assert.equal(merged.hits.length, 2);
	});
});

describe('server response parsing (3.17.F5)', () => {
	it('reads hits and the new fields from a current server', () => {
		const parsed = parseRemoteQueryResponse(JSON.stringify({
			note: 'Search: path+neural.',
			hits: [
				{ path: 'a.ts', symbol: 'a', start_line: 3, end_line: 9, text: 'body', lane: 'neural', score: 0.5, reason: 'why' },
				{ path: 'b.ts', symbol: 'b', start_line: 1, lane: 'something-new' },
				{ symbol: 'no path', start_line: 1 },
			],
			classification: { class: 'concept', weights: { neural: 2, fts: 1.2, bogus: 'x' } },
			capabilities: { neural: true, rerank_model: 'qwen3-reranker', context: true, classifier: true },
			lanes_used: ['path', 'neural'],
			took_ms: 42,
		}))!;
		assert.equal(parsed.hits.length, 2);
		assert.equal(parsed.hits[0].endLine, 9);
		assert.equal(parsed.hits[0].reason, 'why');
		assert.equal(parsed.hits[1].lane, 'fts', 'an unknown lane falls back to fts');
		assert.deepEqual(parsed.classification, { class: 'concept', weights: { neural: 2, fts: 1.2 } });
		assert.equal(parsed.capabilities?.rerank_model, 'qwen3-reranker');
		assert.deepEqual(parsed.lanesUsed, ['path', 'neural']);
		assert.equal(parsed.tookMs, 42);
	});

	it('ignores classification and capabilities when an older server omits them', () => {
		const parsed = parseRemoteQueryResponse(JSON.stringify({ hits: [{ path: 'a.ts', symbol: 'a', start_line: 1, lane: 'fts' }] }))!;
		assert.equal(parsed.hits.length, 1);
		assert.equal(parsed.classification, undefined);
		assert.equal(parsed.capabilities, undefined);
		assert.equal(parsed.lanesUsed, undefined);
	});

	it('returns undefined for malformed bodies instead of throwing', () => {
		assert.equal(parseRemoteQueryResponse('not json'), undefined);
		assert.equal(parseRemoteQueryResponse('null'), undefined);
		assert.deepEqual(parseRemoteQueryResponse('{"hits": 5}')?.hits, []);
	});
});

describe('parseRemoteQueryResponse query id (8.5.B1)', () => {
	it('keeps a short query_id and ignores a missing or oversized one', () => {
		const hit = { path: 'a.ts', start_line: 1, text: 'x', lane: 'fts', score: 1 };
		assert.equal(parseRemoteQueryResponse(JSON.stringify({ hits: [hit], query_id: 'abc123' }))?.queryId, 'abc123');
		assert.equal(parseRemoteQueryResponse(JSON.stringify({ hits: [hit] }))?.queryId, undefined);
		assert.equal(parseRemoteQueryResponse(JSON.stringify({ hits: [hit], query_id: 'x'.repeat(80) }))?.queryId, undefined);
		assert.equal(parseRemoteQueryResponse(JSON.stringify({ hits: [hit], query_id: 7 }))?.queryId, undefined);
	});
});
