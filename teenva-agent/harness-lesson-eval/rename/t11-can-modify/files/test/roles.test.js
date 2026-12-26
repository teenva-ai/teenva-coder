import test from 'node:test';
import assert from 'node:assert/strict';
import { CAN_EDIT } from '../src/auth/permissions.js';
import { ROLES } from '../src/auth/roles.js';
import { badge } from '../src/ui/badge.js';

test('authors may edit', () => {
	assert.ok(ROLES.author.includes(CAN_EDIT));
	assert.equal(badge({ permissions: ROLES.guest }), 'Reader');
});
