import test from 'node:test';
import assert from 'node:assert/strict';
import { profileView } from '../src/views/profile.js';

const fake = { fetchUser: () => ({ name: 'Ann', team: 1 }), fetchTeam: () => ({ name: 'Core' }) };

test('shows the profile', () => {
	assert.equal(profileView(fake, 1), 'Ann (Core)');
});
