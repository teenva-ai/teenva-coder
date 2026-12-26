import test from 'node:test';
import assert from 'node:assert/strict';
import { withRetry } from '../src/http/retry.js';

test('retries until it works', () => {
	const result = withRetry({ maxRetries: 2 }, attempt => {
		if (attempt < 2) throw new Error('no');
		return attempt;
	});
	assert.equal(result, 2);
});
