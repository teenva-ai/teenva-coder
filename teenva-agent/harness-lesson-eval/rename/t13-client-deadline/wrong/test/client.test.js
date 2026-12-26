import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../src/http/client.js';

test('uses the options', () => {
	assert.equal(createClient({ deadline: 900, attempts: 3 }).perAttempt(), 300);
	assert.throws(() => createClient({ retries: 1 }), TypeError);
});
