import test from 'node:test';
import assert from 'node:assert/strict';
import { createUploads } from '../src/index.js';
import { LimitError } from '../src/errors.js';

test('stops at the daily limit', () => {
	const upload = createUploads({ perDay: 1, disk: 10 });
	assert.equal(upload(1), 1);
	assert.throws(() => upload(1), LimitError);
});
