import test from 'node:test';
import assert from 'node:assert/strict';
import { guard } from '../src/http/guard.js';
import { ROLES } from '../src/auth/roles.js';

test('guests may only read', () => {
	assert.equal(guard({ permissions: ROLES.guest }, 'GET /pages'), 200);
	assert.equal(guard({ permissions: ROLES.guest }, 'DELETE /pages'), 403);
});
