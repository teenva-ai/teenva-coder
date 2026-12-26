import test from 'node:test';
import assert from 'node:assert/strict';
import { requireAdmin, requireLogin } from '../src/middleware/auth.js';

test('refuses strangers', () => {
	assert.deepEqual(requireLogin({}), { status: 401 });
	assert.equal(requireLogin({ user: {} }), null);
	assert.deepEqual(requireAdmin({ user: {} }), { status: 403 });
});
