import test from 'node:test';
import assert from 'node:assert/strict';
import { requireAdmin, requireAuth } from '../src/middleware/auth.js';

test('refuses strangers', () => {
	assert.deepEqual(requireAuth({}), { status: 401 });
	assert.equal(requireAuth({ user: {} }), null);
	assert.deepEqual(requireAdmin({ user: {} }), { status: 403 });
});
