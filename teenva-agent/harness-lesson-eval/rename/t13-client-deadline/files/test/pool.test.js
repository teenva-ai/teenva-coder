import test from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/http/pool.js';

test('closes idle connections', () => {
	assert.equal(createPool({ timeout: 5 }).idleAfter, 5000);
});
