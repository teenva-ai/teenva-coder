import assert from 'node:assert/strict';
import { createLimiter } from './src/limiter.js';
import { createApi } from './src/routes.js';

const run = (options, times) => {
	const limiter = createLimiter(options);
	return times.map(time => limiter.check('a', time).allowed);
};
const minute = { limit: 3, windowMs: 60_000 };
assert.deepEqual(run(minute, [0, 10_000, 20_000, 30_000, 60_000]), [true, true, true, false, true]);
assert.deepEqual(run(minute, [0, 10_000, 20_000, 30_000, 40_000, 50_000, 59_999, 60_000, 60_001, 70_000]), [true, true, true, false, false, false, false, true, false, true]);
assert.deepEqual(run({ limit: 1, windowMs: 100 }, [0, 50, 99, 100, 199, 200]), [true, false, false, true, false, true]);
const limiter = createLimiter({ limit: 2, windowMs: 1000 });
limiter.check('a', 0);
assert.deepEqual(limiter.check('a', 100), { allowed: true, remaining: 0 });
assert.deepEqual(limiter.check('a', 200), { allowed: false, retryAfterMs: 800 });
assert.deepEqual(limiter.check('a', 300), { allowed: false, retryAfterMs: 700 });
assert.equal(createApi()({ client: 'x' }, 0).status, 200);
