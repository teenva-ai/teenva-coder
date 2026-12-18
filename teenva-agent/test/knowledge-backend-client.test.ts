import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BackendBoost } from '../src/backend-boost.ts';
import { knowledgeFeedback, knowledgeManifest, knowledgePack } from '../src/coding-intel-client.ts';
import { createKnowledgeBackendClient } from '../src/knowledge/remote.ts';
import { createKnowledgeService } from '../src/knowledge/service.ts';

interface Call { method: string; path: string; headers: Record<string, string>; body: unknown }

function server(routes: Record<string, (call: Call) => { status: number; body?: unknown; text?: string; headers?: Record<string, string> }>) {
	const calls: Call[] = [];
	const impl = (async (url: string, init?: RequestInit) => {
		const path = new URL(url).pathname;
		const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
		const call: Call = { method: init?.method ?? 'GET', path, headers, body: init?.body ? JSON.parse(String(init.body)) : undefined };
		calls.push(call);
		const route = routes[`${call.method} ${path}`];
		const out = route ? route(call) : { status: 404, body: {} };
		return new Response(out.status === 304 ? null : (out.text ?? JSON.stringify(out.body ?? {})), { status: out.status, headers: { 'content-type': 'application/json', ...out.headers } });
	}) as unknown as typeof fetch;
	return { impl, calls };
}

const CAPS = { status: 200, body: { version: 1, features: { knowledge: true }, knowledge: { pack_version: '0.1.0', pack_hash: 'abc' } } };

function boostOver(routes: Parameters<typeof server>[0]) {
	const s = server({ 'POST /agent-tools/capabilities': () => CAPS, ...routes });
	const boost = new BackendBoost(async () => ({ baseUrl: 'http://srv', apiKey: 'fake-key', fetchImpl: s.impl }));
	return { boost, ...s };
}

describe('coding-intel-client: knowledge calls', () => {
	it('keeps the raw knowledge capability for the manifest comparison', async () => {
		const { boost } = boostOver({});
		assert.deepEqual(await boost.capability('knowledge'), { pack_version: '0.1.0', pack_hash: 'abc' });
		assert.equal(await boost.capability('nothing'), undefined);
	});

	it('manifest is a GET and is validated', async () => {
		const { boost, calls } = boostOver({
			'GET /agent-tools/knowledge/manifest': () => ({ status: 200, body: { pack_version: '0.2.0', pack_hash: 'h2', rules: 10 } }),
		});
		const m = await knowledgeManifest(boost);
		assert.equal(m?.pack_hash, 'h2');
		assert.ok(calls.some(c => c.method === 'GET' && c.path.endsWith('/knowledge/manifest')));
		const bad = boostOver({ 'GET /agent-tools/knowledge/manifest': () => ({ status: 200, body: { nope: 1 } }) });
		assert.equal(await knowledgeManifest(bad.boost), undefined);
	});

	it('pack sends If-None-Match and understands 304 and 200 with an ETag', async () => {
		const { boost, calls } = boostOver({
			'GET /agent-tools/knowledge/pack': call => call.headers['if-none-match'] === '"h1"'
				? { status: 304 }
				: { status: 200, text: '{"pack":true}', headers: { etag: '"h2"' } },
		});
		assert.equal(await knowledgePack(boost, 'h1'), 'not-modified');
		assert.deepEqual(await knowledgePack(boost, 'old'), { etag: 'h2', body: '{"pack":true}' });
		assert.deepEqual(await knowledgePack(boost), { etag: 'h2', body: '{"pack":true}' });
		assert.deepEqual(calls.filter(c => c.path.endsWith('/pack')).map(c => c.headers['if-none-match']), ['"h1"', '"old"', undefined]);
	});

	it('pack is undefined on a server error', async () => {
		const { boost } = boostOver({ 'GET /agent-tools/knowledge/pack': () => ({ status: 503 }) });
		assert.equal(await knowledgePack(boost), undefined);
	});

	it('feedback posts counters and never throws', async () => {
		const { boost, calls } = boostOver({ 'POST /agent-tools/knowledge/feedback': () => ({ status: 200, body: { ok: true } }) });
		await knowledgeFeedback(boost, 'SEC-INJ-001', 'applied');
		assert.deepEqual(calls.find(c => c.path.endsWith('/feedback'))?.body, { rule_id: 'SEC-INJ-001', outcome: 'applied' });
		const off = new BackendBoost(async () => undefined);
		await knowledgeFeedback(off, 'SEC-INJ-001', 'applied');
	});
});

describe('createKnowledgeBackendClient', () => {
	const contextAnswer = {
		text: '[SEC-INJ-001] MUST (block): x', classification: 'task', gate: { passed: true, reason: 'pull' }, pack_hash: 'abc',
		rules: [{ id: 'SEC-INJ-001', level: 'must', severity: 'block', score: 1, lane: 'bm25' }],
	};

	it('learns availability from the capabilities and answers context', async () => {
		const { boost, calls } = boostOver({ 'POST /agent-tools/knowledge/context': () => ({ status: 200, body: contextAnswer }) });
		const client = createKnowledgeBackendClient(boost);
		assert.equal(client.available(), false, 'unknown until refreshed');
		await client.refresh!();
		assert.equal(client.available(), true);
		const got = await client.context({ query: 'sql', mode: 'pull', stack: { languages: ['python'], frameworks: [], domains: [] }, excludeIds: ['A-B-001'], tokenBudget: 300, detail: true });
		assert.equal(got?.origin, 'backend');
		assert.equal(got?.rules[0].id, 'SEC-INJ-001');
		const body = calls.find(c => c.path.endsWith('/context'))!.body as Record<string, unknown>;
		assert.deepEqual(body, { query: 'sql', mode: 'pull', stack: { languages: ['python'] }, exclude_ids: ['A-B-001'], token_budget: 300, detail: true });
	});

	it('uses the search endpoint for a pull with topics or a limit, and trims to the server limits', async () => {
		const { boost, calls } = boostOver({ 'POST /agent-tools/knowledge/search': () => ({ status: 200, body: contextAnswer }) });
		const client = createKnowledgeBackendClient(boost);
		await client.refresh!();
		await client.context({ query: 'x'.repeat(900), mode: 'pull', topics: ['security'], limit: 99, activePaths: Array.from({ length: 50 }, (_, i) => `src/f${i}.ts`) });
		const body = calls.find(c => c.path.endsWith('/search'))!.body as { query: string; limit: number; topics: string[]; active_paths: string[] };
		assert.equal(body.query.length, 500);
		assert.equal(body.limit, 8);
		assert.deepEqual(body.topics, ['security']);
		assert.equal(body.active_paths.length, 32);
	});

	it('rejects on a server error (counts for the breaker) but resolves undefined on a 4xx refusal', async () => {
		let status = 500;
		const { boost } = boostOver({ 'POST /agent-tools/knowledge/context': () => ({ status, body: {} }) });
		const client = createKnowledgeBackendClient(boost);
		await client.refresh!();
		await assert.rejects(client.context({ query: 'sql', mode: 'push' }));
		status = 422;
		assert.equal(await client.context({ query: 'sql', mode: 'push' }), undefined);
		status = 429;
		await assert.rejects(client.context({ query: 'sql', mode: 'push' }));
	});

	it('is unavailable when signed out or when the server does not advertise knowledge', async () => {
		const out = createKnowledgeBackendClient(new BackendBoost(async () => undefined));
		await out.refresh!();
		assert.equal(out.available(), false);
		const s = server({ 'POST /agent-tools/capabilities': () => ({ status: 200, body: { features: { review: true } } }) });
		const old = createKnowledgeBackendClient(new BackendBoost(async () => ({ baseUrl: 'http://srv', apiKey: 'k', fetchImpl: s.impl })));
		await old.refresh!();
		assert.equal(old.available(), false);
	});

	it('works end to end through the service: backend first, the circuit opens on a dead server', async () => {
		let up = true;
		const { boost, calls } = boostOver({ 'POST /agent-tools/knowledge/context': () => up ? { status: 200, body: contextAnswer } : { status: 502, body: {} } });
		const svc = createKnowledgeService({ client: createKnowledgeBackendClient(boost) });
		const first = await svc.query({ query: 'how to avoid sql injection', mode: 'pull' });
		assert.equal(first.origin, 'backend');
		assert.equal(svc.status().backend, 'ok');
		up = false;
		for (let i = 0; i < 3; i++) {
			const r = await svc.query({ query: `how to avoid sql injection ${i}`, mode: 'pull' });
			assert.equal(r.origin, 'local');
		}
		assert.equal(svc.status().backend, 'circuit-open');
		const before = calls.length;
		await svc.query({ query: 'how to avoid sql injection again', mode: 'pull' });
		assert.equal(calls.length, before, 'nothing is sent while the circuit is open');
	});
});
