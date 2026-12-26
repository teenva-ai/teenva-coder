import test from 'node:test';
import assert from 'node:assert/strict';
import { errors, handle } from '../src/index.js';

test('answers with a status', () => {
	assert.equal(handle(new Map(), () => 1).status, 200);
	const failed = handle(new Map(), () => { throw new errors.LoginError('no'); });
	assert.deepEqual(failed, { status: 401, body: { code: 'E_LOGIN', message: 'no' } });
});
