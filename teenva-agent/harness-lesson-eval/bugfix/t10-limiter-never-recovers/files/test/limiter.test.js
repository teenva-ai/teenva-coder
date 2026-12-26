import test from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter } from '../src/limiter.js';
import { createApi } from '../src/routes.js';

test('counts down and then refuses', () => {
	const limiter = createLimiter({ limit: 2, windowMs: 1000 });
	assert.deepEqual(limiter.check('a', 0), { allowed: true, remaining: 1 });
	assert.deepEqual(limiter.check('a', 100), { allowed: true, remaining: 0 });
	assert.deepEqual(limiter.check('a', 200), { allowed: false, retryAfterMs: 800 });
	assert.equal(limiter.check('b', 200).allowed, true);
});

test('reset forgets a client', () => {
	const limiter = createLimiter({ limit: 1, windowMs: 1000 });
	limiter.check('a', 0);
	limiter.reset('a');
	assert.equal(limiter.check('a', 1).allowed, true);
});

test('a client that waits as told is let in', () => {
	const api = createApi();
	for (const second of [0, 10, 20]) {
		assert.equal(api({ client: 'a' }, second * 1000).status, 200);
	}
	const refused = api({ client: 'a' }, 30_000);
	assert.equal(refused.status, 429);
	assert.equal(refused.headers['retry-after'], '30');
	assert.equal(api({ client: 'a' }, 60_000).status, 200);
});
