import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BackendBoost } from '../src/backend-boost.ts';

function fakeFetch(routes: Record<string, () => { status: number; body: unknown }>) {
	const calls: string[] = [];
	const impl = (async (url: string) => {
		const path = new URL(url).pathname;
		calls.push(path);
		const route = routes[path];
		const { status, body } = route ? route() : { status: 404, body: {} };
		return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
	}) as unknown as typeof fetch;
	return { impl, calls };
}

describe('BackendBoost', () => {
	it('is off with no account, and never throws', async () => {
		const boost = new BackendBoost(async () => undefined);
		assert.equal(await boost.has('knowledge'), false);
		assert.equal(await boost.post('knowledge', '/agent-tools/knowledge/search', {}), undefined);
	});

	it('asks the server once, then serves features from the answer', async () => {
		const { impl, calls } = fakeFetch({
			'/agent-tools/capabilities': () => ({ status: 200, body: { features: { knowledge: true, review: false } } }),
			'/agent-tools/knowledge/search': () => ({ status: 200, body: { cards: [1] } }),
		});
		const boost = new BackendBoost(async () => ({ baseUrl: 'http://srv', apiKey: 'k', fetchImpl: impl }));
		assert.equal(await boost.has('knowledge'), true);
		assert.equal(await boost.has('review'), false);
		assert.deepEqual(await boost.post('knowledge', '/agent-tools/knowledge/search', { q: 'x' }), { cards: [1] });
		assert.equal(await boost.post('review', '/agent-tools/review', {}), undefined);
		assert.equal(calls.filter(path => path.endsWith('/capabilities')).length, 1);
	});

	it('treats an older server with no capabilities route as having nothing', async () => {
		const { impl } = fakeFetch({});
		const boost = new BackendBoost(async () => ({ baseUrl: 'http://srv', apiKey: 'k', fetchImpl: impl }));
		assert.equal(await boost.has('knowledge'), false);
	});

	it('leaves a failing feature alone for a while, then tries again', async () => {
		let now = 1_000;
		let healthy = false;
		const { impl, calls } = fakeFetch({
			'/agent-tools/capabilities': () => ({ status: 200, body: { features: { review: true } } }),
			'/agent-tools/review': () => healthy ? { status: 200, body: { ok: true } } : { status: 500, body: {} },
		});
		const boost = new BackendBoost(async () => ({ baseUrl: 'http://srv', apiKey: 'k', fetchImpl: impl }), { now: () => now, backoffMs: 60_000 });
		assert.equal(await boost.post('review', '/agent-tools/review', {}), undefined);
		assert.equal(await boost.post('review', '/agent-tools/review', {}), undefined);
		assert.equal(calls.filter(path => path.endsWith('/review')).length, 1, 'no second call during the backoff');
		now += 61_000;
		healthy = true;
		assert.deepEqual(await boost.post('review', '/agent-tools/review', {}), { ok: true });
	});

	it('can be switched off, which forces the local path', async () => {
		const { impl } = fakeFetch({ '/agent-tools/capabilities': () => ({ status: 200, body: { features: { review: true } } }) });
		let on = false;
		const boost = new BackendBoost(async () => ({ baseUrl: 'http://srv', apiKey: 'k', fetchImpl: impl }), { enabled: () => on });
		assert.equal(await boost.has('review'), false);
		on = true;
		assert.equal(await boost.has('review'), true);
	});
});
