import test from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/server/boot.js';
import { health } from '../src/server/health.js';

test('boots with a current database', () => {
	const db = { applied: [] };
	assert.equal(health(db), 'migrations pending');
	assert.deepEqual(boot(db), { ready: true, applied: 3 });
	assert.equal(health(db), 'ok');
});
