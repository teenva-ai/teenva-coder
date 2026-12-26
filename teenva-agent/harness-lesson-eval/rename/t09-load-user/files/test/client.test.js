import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient } from '../src/api/client.js';

test('asks for the user', () => {
	const client = new ApiClient(url => ({ url }));
	assert.equal(client.fetchUser(3).url, '/users/3');
	assert.equal(client.fetchTeam(4).url, '/teams/4');
});
