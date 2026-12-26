import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TtlCache } from '../src/ttl-cache.ts';
import { WORKING_STYLE_NOTE } from '../src/working-style.ts';

describe('ttl cache', () => {
	it('loads once per key inside the ttl and again after it', async () => {
		let now = 1_000;
		let loads = 0;
		const cache = new TtlCache<number>(100, () => now);
		const load = async () => ++loads;
		assert.equal(await cache.get('a', load), 1);
		assert.equal(await cache.get('a', load), 1);
		assert.equal(await cache.get('b', load), 2);
		now += 101;
		assert.equal(await cache.get('a', load), 3);
		assert.equal(loads, 3);
	});

	it('shares one load between concurrent callers', async () => {
		let loads = 0;
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		const cache = new TtlCache<string>(1_000);
		const load = async () => { loads++; await gate; return 'map'; };
		const first = cache.get('root', load);
		const second = cache.get('root', load);
		release();
		assert.deepEqual(await Promise.all([first, second]), ['map', 'map']);
		assert.equal(loads, 1);
	});

	it('does not keep a failed load', async () => {
		let loads = 0;
		const cache = new TtlCache<string>(1_000);
		await assert.rejects(cache.get('root', async () => { loads++; throw new Error('boom'); }), /boom/);
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(await cache.get('root', async () => { loads++; return 'ok'; }), 'ok');
		assert.equal(loads, 2);
		assert.equal(await cache.get('root', async () => { loads++; return 'again'; }), 'ok');
	});

	it('clears one key or all keys', async () => {
		const cache = new TtlCache<number>(1_000);
		let n = 0;
		await cache.get('a', async () => ++n);
		await cache.get('b', async () => ++n);
		cache.clear('a');
		assert.equal(cache.size, 1);
		assert.equal(await cache.get('a', async () => ++n), 3);
		cache.clear();
		assert.equal(cache.size, 0);
	});

	it('drops the oldest key past the size limit', async () => {
		const cache = new TtlCache<number>(1_000, Date.now, 2);
		let n = 0;
		for (const key of ['a', 'b', 'c']) {
			await cache.get(key, async () => ++n);
		}
		assert.equal(cache.size, 2);
		assert.equal(await cache.get('a', async () => ++n), 4);
	});
});

describe('working style note', () => {
	it('tells the model to keep small tasks short and batch independent tool calls', () => {
		assert.match(WORKING_STYLE_NOTE, /small change or a bug fix/);
		assert.match(WORKING_STYLE_NOTE, /one turn by calling the tools together/);
		assert.match(WORKING_STYLE_NOTE, /definition and search for where it is used/);
		assert.match(WORKING_STYLE_NOTE, /Run the same check again/);
		assert.match(WORKING_STYLE_NOTE, /same approach failed twice/);
		assert.match(WORKING_STYLE_NOTE, /Change only what the task needs/);
		assert.match(WORKING_STYLE_NOTE, /end with a short summary/);
		assert.match(WORKING_STYLE_NOTE, /only after its check passed/);
		assert.doesNotMatch(WORKING_STYLE_NOTE, /\d{4}-\d{2}-\d{2}/, 'must stay static so the prompt prefix does not change');
	});
});
