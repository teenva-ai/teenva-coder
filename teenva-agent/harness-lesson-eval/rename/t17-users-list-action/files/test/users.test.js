import test from 'node:test';
import assert from 'node:assert/strict';
import { index, show } from '../src/controllers/users.js';

test('lists and shows users', () => {
	assert.equal(index(), 'Ann, Bo');
	assert.equal(show({ id: '2' }), 'Bo');
});
