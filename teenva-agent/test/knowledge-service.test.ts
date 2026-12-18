import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { KnowledgeBackendClient, KnowledgeQuery, KnowledgeResult } from '../src/knowledge/api.ts';
import { loadBundledPack } from '../src/knowledge/bundled.ts';
import type { LayerSource } from '../src/knowledge/layers.ts';
import { createKnowledgeService, type KnowledgeServiceImpl } from '../src/knowledge/service.ts';
import { ResultCache, splitRuleLines, toKnowledgeResult } from '../src/knowledge/remote.ts';

const STACK = { languages: ['python'], frameworks: ['fastapi'], domains: ['web'] };
const QUERY = 'build a login form with password reset and a sql query';

/** A stand-in for the server: the same engine, answering as `origin: backend`. */
const server = createKnowledgeService();

function serverAnswer(q: KnowledgeQuery): KnowledgeResult {
	return { ...server.queryLocal(q), origin: 'backend' };
}

interface Fake extends KnowledgeBackendClient {
	calls: KnowledgeQuery[];
	feedbackCalls: string[];
	state: { available: boolean; handler: (q: KnowledgeQuery, signal?: AbortSignal) => Promise<KnowledgeResult | undefined> };
}

function fakeClient(handler?: Fake['state']['handler']): Fake {
	const calls: KnowledgeQuery[] = [];
	const feedbackCalls: string[] = [];
	const state = { available: true, handler: handler ?? (async q => serverAnswer(q)) };
	return {
		calls, feedbackCalls, state,
		available: () => state.available,
		refresh: async () => undefined,
		context: async (q, signal) => { calls.push(q); return state.handler(q, signal); },
		manifest: async () => undefined,
		pack: async () => undefined,
		feedback: async (id, outcome) => { feedbackCalls.push(`${id}:${outcome}`); },
	};
}

function neverAnswers(): Fake['state']['handler'] {
	return (_q, signal) => new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));
}

function layer(value: unknown): LayerSource {
	return { layer: 'project', file: 'p.json', text: JSON.stringify(value) };
}

const PROJECT_RULE = {
	id: 'PRJ-API-001', title: 'House retry helper', rule: 'Every call that frobnicates widgets must go through retryWithBackoff(); never call the raw client.',
	level: 'must', severity: 'warn', concern: 'team.frobnication', triggers: ['frobnicate widgets'],
};

function svc(client?: KnowledgeBackendClient, extra: { now?: () => number; pushCapMs?: number; pullCapMs?: number } = {}): KnowledgeServiceImpl {
	return createKnowledgeService({ client, now: extra.now, gate: { pushCapMs: extra.pushCapMs ?? 60, pullCapMs: extra.pullCapMs ?? 90 } });
}

describe('KnowledgeService: backend first, local fallback', () => {
	it('with no backend the local engine answers, synchronously consistent with queryLocal', async () => {
		const s = svc();
		const got = await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		const local = s.queryLocal({ query: QUERY, stack: STACK, mode: 'pull' });
		assert.equal(got.origin, 'local');
		assert.equal(got.text, local.text);
		assert.deepEqual(got.rules.map(r => r.id), local.rules.map(r => r.id));
		assert.equal(s.status().backend, 'unavailable');
	});

	it('uses the backend answer when it arrives in time', async () => {
		const client = fakeClient(async q => ({ ...serverAnswer(q), text: '[SRV-X-001] MUST (block): from the server', rules: [{ id: 'SRV-X-001', level: 'must', severity: 'block', score: 1, lane: 'bm25' }] }));
		const s = svc(client);
		const got = await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		assert.equal(got.origin, 'backend');
		assert.match(got.text, /SRV-X-001/);
		assert.equal(client.calls.length, 1);
		assert.equal(client.calls[0].mode, 'pull');
		assert.equal(s.status().backend, 'ok');
	});

	it('falls back to the local answer when the backend is slower than the cap (push 400 ms by default)', async () => {
		const client = fakeClient(neverAnswers());
		const s = svc(client, { pushCapMs: 40 });
		const t0 = performance.now();
		const got = await s.query({ query: QUERY, stack: STACK, mode: 'push' });
		const took = performance.now() - t0;
		assert.equal(got.origin, 'local');
		assert.ok(took >= 35 && took < 400, `took ${took}`);
		assert.ok(got.text.length > 0);
	});

	it('pull waits longer than push', async () => {
		let answerAfterMs = 70;
		const client = fakeClient(async q => { await new Promise(r => setTimeout(r, answerAfterMs)); return serverAnswer(q); });
		const s = svc(client, { pushCapMs: 30, pullCapMs: 150 });
		assert.equal((await s.query({ query: QUERY, stack: STACK, mode: 'push' })).origin, 'local');
		assert.equal((await s.query({ query: QUERY, stack: STACK, mode: 'pull' })).origin, 'backend');
		answerAfterMs = 0;
	});

	it('the default caps are 400 ms (push) and 700 ms (pull)', async () => {
		const { PUSH_CAP_MS, PULL_CAP_MS, BREAKER_FAILURES, BREAKER_COOLDOWN_MS } = await import('../src/knowledge/remote.ts');
		assert.deepEqual([PUSH_CAP_MS, PULL_CAP_MS, BREAKER_FAILURES, BREAKER_COOLDOWN_MS], [400, 700, 3, 60_000]);
	});

	it('an error from the backend is silent', async () => {
		const client = fakeClient(async () => { throw new Error('503'); });
		const s = svc(client);
		const got = await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		assert.equal(got.origin, 'local');
		assert.ok(got.rules.length > 0);
	});

	it('a backend that declines (undefined) leaves the local answer and does not count as a failure', async () => {
		const client = fakeClient(async () => undefined);
		const s = svc(client);
		for (let i = 0; i < 5; i++) {
			await s.query({ query: `${QUERY} ${i}`, stack: STACK, mode: 'pull' });
		}
		assert.equal(s.status().backend, 'ok');
		assert.equal(client.calls.length, 5);
	});

	it('an aborted signal skips the backend and still answers', async () => {
		const client = fakeClient();
		const s = svc(client);
		const ac = new AbortController();
		ac.abort();
		const got = await s.query({ query: QUERY, stack: STACK, mode: 'pull' }, ac.signal);
		assert.equal(got.origin, 'local');
		assert.equal(client.calls.length, 0);
	});

	it('a backend that is not advertised is never called', async () => {
		const client = fakeClient();
		client.state.available = false;
		const s = svc(client);
		await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		assert.equal(client.calls.length, 0);
		assert.equal(s.status().backend, 'unavailable');
	});
});

describe('KnowledgeService: circuit breaker', () => {
	it('opens after three failures for 60 s, then tries again', async () => {
		let now = 1_000_000;
		const client = fakeClient(async () => { throw new Error('boom'); });
		const s = svc(client, { now: () => now });
		for (let i = 0; i < 3; i++) {
			await s.query({ query: `${QUERY} ${i}`, stack: STACK, mode: 'pull' });
		}
		assert.equal(client.calls.length, 3);
		assert.equal(s.status().backend, 'circuit-open');
		const skipped = await s.query({ query: `${QUERY} later`, stack: STACK, mode: 'pull' });
		assert.equal(skipped.origin, 'local');
		assert.equal(client.calls.length, 3, 'no call while the breaker is open');
		now += 59_000;
		await s.query({ query: `${QUERY} later 2`, stack: STACK, mode: 'pull' });
		assert.equal(client.calls.length, 3);
		now += 2_000;
		client.state.handler = async q => serverAnswer(q);
		const back = await s.query({ query: `${QUERY} later 3`, stack: STACK, mode: 'pull' });
		assert.equal(client.calls.length, 4);
		assert.equal(back.origin, 'backend');
		assert.equal(s.status().backend, 'ok');
	});

	it('timeouts count as failures', async () => {
		const client = fakeClient(neverAnswers());
		const s = svc(client, { pushCapMs: 15 });
		for (let i = 0; i < 3; i++) {
			await s.query({ query: `${QUERY} ${i}`, stack: STACK, mode: 'push' });
		}
		assert.equal(s.status().backend, 'circuit-open');
	});

	it('a success resets the count', async () => {
		let fail = true;
		const client = fakeClient(async q => { if (fail) { throw new Error('x'); } return serverAnswer(q); });
		const s = svc(client);
		await s.query({ query: `${QUERY} a`, stack: STACK, mode: 'pull' });
		await s.query({ query: `${QUERY} b`, stack: STACK, mode: 'pull' });
		fail = false;
		await s.query({ query: `${QUERY} c`, stack: STACK, mode: 'pull' });
		fail = true;
		await s.query({ query: `${QUERY} d`, stack: STACK, mode: 'pull' });
		await s.query({ query: `${QUERY} e`, stack: STACK, mode: 'pull' });
		assert.equal(s.status().backend, 'ok', 'two failures after a success do not open it');
	});
});

describe('KnowledgeService: merge with the local layers', () => {
	it('adds project rules the server cannot know, and replaces a server rule of the same concern', async () => {
		const client = fakeClient();
		const s = svc(client);
		const concern = s.get('SEC-INJ-001')!.concern;
		s.setLayerSources([layer({ rules: [PROJECT_RULE, { ...PROJECT_RULE, id: 'PRJ-SQL-001', concern, triggers: ['sql query'], rule: 'Use the query builder in src/db/query.ts for every SQL statement; raw SQL needs review.' }] })]);
		const got = await s.query({ query: `${QUERY} and frobnicate widgets`, stack: STACK, mode: 'pull', limit: 8 });
		const ids = got.rules.map(r => r.id);
		assert.equal(got.origin, 'merged');
		assert.ok(ids.includes('PRJ-API-001'), ids.join());
		assert.ok(ids.includes('PRJ-SQL-001'));
		assert.ok(!ids.includes('SEC-INJ-001'), 'same concern: the project rule wins');
		assert.match(got.text, /\[PRJ-API-001\] MUST \(warn\)/);
		assert.equal(new Set(ids).size, ids.length, 'no duplicates');
	});

	it('drops what a layer disabled even when the server returns it', async () => {
		const client = fakeClient();
		const s = svc(client);
		const first = (await s.query({ query: QUERY, stack: STACK, mode: 'pull' })).rules[0].id;
		s.setLayerSources([layer({ disable: [first] })]);
		const got = await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		assert.ok(!got.rules.some(r => r.id === first));
		assert.ok(!got.text.includes(`[${first}]`));
	});

	it('renders a re-levelled server rule with the local override', async () => {
		const client = fakeClient();
		const s = svc(client);
		const id = (await s.query({ query: QUERY, stack: STACK, mode: 'pull' })).rules.find(r => r.severity !== 'hint')!.id;
		s.setLayerSources([layer({ override: { [id]: { level: 'may', severity: 'hint' } } })]);
		const got = await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		const line = got.text.split('\n').find(l => l.startsWith(`[${id}]`));
		assert.match(line ?? '', /MAY \(hint\)/);
		assert.equal(got.rules.find(r => r.id === id)?.level, 'may');
	});

	it('keeps the server line of a rule the local pack does not know (a newer server pack)', async () => {
		const client = fakeClient(async q => ({
			...serverAnswer(q),
			text: '[SRV-NEW-001] SHOULD (warn): a rule that only the newer server pack has',
			rules: [{ id: 'SRV-NEW-001', level: 'should', severity: 'warn', score: 2, lane: 'bm25' }],
		}));
		const s = svc(client);
		const got = await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		assert.equal(got.text, '[SRV-NEW-001] SHOULD (warn): a rule that only the newer server pack has');
	});

	it('never returns excluded ids, from either side', async () => {
		const client = fakeClient();
		const s = svc(client);
		const all = await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		const excluded = all.rules.slice(0, 2).map(r => r.id);
		// a server that ignores exclude_ids
		client.state.handler = async () => ({ ...all, origin: 'backend' as const });
		const got = await s.query({ query: QUERY, stack: STACK, mode: 'pull', excludeIds: excluded });
		for (const id of excluded) {
			assert.ok(!got.rules.some(r => r.id === id));
			assert.ok(!got.text.includes(`[${id}]`));
		}
		assert.ok(got.rules.length > 0);
	});

	it('an empty (gated) server answer stays empty, layer rules aside', async () => {
		const client = fakeClient(async () => ({ text: '', rules: [], classification: 'task', gate: { passed: false, reason: 'low-confidence' }, origin: 'backend', tookMs: 1, packHash: 'x' }));
		const s = svc(client);
		const got = await s.query({ query: 'hello there', stack: STACK, mode: 'push' });
		assert.equal(got.text, '');
		assert.equal(got.gate.passed, false);
		s.setLayerSources([layer({ rules: [PROJECT_RULE] })]);
		const withLayer = await s.query({ query: 'please frobnicate widgets now', stack: STACK, mode: 'push' });
		assert.deepEqual(withLayer.rules.map(r => r.id), ['PRJ-API-001']);
		assert.equal(withLayer.origin, 'merged');
	});

	it('respects the token budget of the merged text', async () => {
		const client = fakeClient();
		const s = svc(client);
		const got = await s.query({ query: QUERY, stack: STACK, mode: 'pull', tokenBudget: 120, limit: 8 });
		assert.ok(got.text.length / 4 <= 140, `text is ${got.text.length} chars`);
	});
});

describe('KnowledgeService: result cache', () => {
	it('answers a repeat (and a trivially different spelling) from the cache without asking the backend', async () => {
		const client = fakeClient();
		const s = svc(client);
		const a = await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		const b = await s.query({ query: `  ${QUERY.toUpperCase()}  `, stack: STACK, mode: 'pull' });
		assert.equal(client.calls.length, 1);
		assert.equal(b.text, a.text);
		// a different mode, stack or exclude list is a different key
		await s.query({ query: QUERY, stack: STACK, mode: 'push' });
		await s.query({ query: QUERY, stack: { languages: ['go'], frameworks: [], domains: [] }, mode: 'pull' });
		await s.query({ query: QUERY, stack: STACK, mode: 'pull', excludeIds: ['SEC-INJ-001'] });
		assert.equal(client.calls.length, 4);
	});

	it('is dropped when the layers or the pack change', async () => {
		const client = fakeClient();
		const s = svc(client);
		await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		s.setLayerSources([layer({ rules: [PROJECT_RULE] })]);
		await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		assert.equal(client.calls.length, 2);
	});

	it('does not keep a degraded (failed or timed out) answer', async () => {
		const client = fakeClient(async () => { throw new Error('x'); });
		const s = svc(client);
		await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		client.state.handler = async q => serverAnswer(q);
		const second = await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		assert.equal(second.origin, 'backend');
	});

	it('returns copies, so a caller cannot corrupt the cache', async () => {
		const s = svc();
		const a = await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		a.rules.length = 0;
		a.text = '';
		const b = await s.query({ query: QUERY, stack: STACK, mode: 'pull' });
		assert.ok(b.rules.length > 0 && b.text.length > 0);
	});

	it('ResultCache is a bounded LRU with a time to live', () => {
		let now = 0;
		const cache = new ResultCache<number>(2, 100, () => now);
		cache.set('a', 1);
		cache.set('b', 2);
		cache.get('a');
		cache.set('c', 3);
		assert.equal(cache.get('b'), undefined);
		assert.equal(cache.get('a'), 1);
		now = 101;
		assert.equal(cache.get('a'), undefined);
	});
});

describe('KnowledgeService: other methods', () => {
	it('feedback goes to the backend once per rule and outcome, only for known rules, and never throws', () => {
		const client = fakeClient();
		const s = svc(client);
		s.feedback('SEC-INJ-001', 'applied');
		s.feedback('SEC-INJ-001', 'applied');
		s.feedback('SEC-INJ-001', 'wrong');
		s.feedback('NOPE-NOPE-999', 'applied');
		assert.deepEqual(client.feedbackCalls, ['SEC-INJ-001:applied', 'SEC-INJ-001:wrong']);
		svc().feedback('SEC-INJ-001', 'applied');
	});

	it('forFile, mustRulesFor, digest, detectStack and get answer from the local pack', () => {
		const s = svc();
		const stack = s.detectStack({ files: ['src/a.ts', 'src/b.tsx', 'package.json'], manifests: { 'package.json': '{"dependencies":{"react":"18"}}' } });
		assert.ok(stack.languages.includes('typescript') && stack.frameworks.includes('react'), JSON.stringify(stack));
		const digest = s.digest(stack, 250);
		assert.ok(digest.ruleIds.length > 3 && digest.tokens <= 250);
		const attach = s.forFile('src/login.tsx', stack, { exclude: new Set(), max: 3, budgetTokens: 200 });
		assert.ok(attach.ruleIds.length > 0 && attach.ruleIds.length <= 3, JSON.stringify(attach));
		const again = s.forFile('src/login.tsx', stack, { exclude: new Set(attach.ruleIds), max: 3, budgetTokens: 200 });
		assert.ok(again.ruleIds.every(id => !attach.ruleIds.includes(id)));
		const must = s.mustRulesFor(['src/login.tsx', 'server/db.py'], stack);
		assert.ok(must.length > 0 && must.every(r => r.level === 'must'));
		assert.equal(s.get('sec-inj-001')?.id, 'SEC-INJ-001');
		assert.ok(s.get('SEC-INJ-001')?.why, 'detail is loaded lazily');
		assert.equal(s.get('NOPE-NOPE-999'), undefined);
		assert.ok(s.detectors().length > 0);
	});

	it('getDetailed asks the backend only when the local detail is missing', async () => {
		const client = fakeClient();
		let asked = 0;
		client.rule = async id => { asked++; return { id, title: 't', level: 'must', severity: 'block', rule: 'r', why: 'because (server)', concern: 'c', topics: [], applies: {} }; };
		const s = svc(client);
		assert.ok((await s.getDetailed('SEC-INJ-001'))?.why);
		assert.equal(asked, 0);
	});

	it('empty or non-string queries give an empty result, not an error', async () => {
		const s = svc(fakeClient());
		assert.equal((await s.query({ query: '   ', mode: 'push' })).text, '');
		assert.equal(s.queryLocal({ query: undefined as unknown as string }).rules.length, 0);
	});

	it('swapPack replaces the base pack and keeps the layers', () => {
		const s = svc();
		s.setLayerSources([layer({ rules: [PROJECT_RULE] })]);
		s.swapPack(loadBundledPack().pack!, 'server');
		assert.equal(s.status().packSource, 'server');
		assert.equal(s.status().layers.project, 1);
		assert.equal(s.status().layers.server, s.status().activeRules - 1);
	});
});

describe('wire parsing', () => {
	it('splits rendered text into rule lines with their detail', () => {
		const lines = splitRuleLines('[SEC-INJ-001] MUST (block): a\n  why: b\n[DS-PAT-015] SHOULD (warn): c');
		assert.equal(lines.get('SEC-INJ-001'), '[SEC-INJ-001] MUST (block): a\n  why: b');
		assert.equal(lines.get('DS-PAT-015'), '[DS-PAT-015] SHOULD (warn): c');
	});

	it('toKnowledgeResult drops malformed entries and rejects a malformed answer', () => {
		const ok = toKnowledgeResult({
			text: '[A-B-001] MUST (block): x', classification: 'task', gate: { passed: true, reason: 'pull' }, pack_hash: 'h',
			rules: [{ id: 'A-B-001', level: 'must', severity: 'block', score: 1.5, lane: 'bm25' }, { id: 'bad', level: 'loud', severity: 'block', score: 1, lane: 'x' }, null as never],
		}, 5);
		assert.equal(ok?.rules.length, 1);
		assert.equal(ok?.origin, 'backend');
		assert.equal(ok?.packHash, 'h');
		assert.equal(toKnowledgeResult({ nonsense: true } as never, 1), undefined);
		assert.equal(toKnowledgeResult(undefined, 1), undefined);
	});
});
