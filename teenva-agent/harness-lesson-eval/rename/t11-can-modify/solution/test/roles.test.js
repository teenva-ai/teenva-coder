import test from 'node:test';
import assert from 'node:assert/strict';
import { CAN_MODIFY } from '../src/auth/permissions.js';
import { ROLES } from '../src/auth/roles.js';
import { badge } from '../src/ui/badge.js';

test('authors may edit', () => {
	assert.ok(ROLES.author.includes(CAN_MODIFY));
	assert.equal(badge({ permissions: ROLES.guest }), 'Reader');
});
