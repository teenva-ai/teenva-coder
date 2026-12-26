import test from 'node:test';
import assert from 'node:assert/strict';
import { listUsers, importUsers } from '../src/commands/users.js';

test('adds the missing users', () => {
	const context = { users: ['bo'], directory: { ldap: ['bo', 'al'] } };
	assert.equal(importUsers(context, []), '1 users added');
	assert.equal(listUsers(context), 'al, bo');
});
