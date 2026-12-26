import test from 'node:test';
import assert from 'node:assert/strict';
import { openMenu } from '../src/app/menu.js';

test('closes the menu', () => {
	const state = {};
	openMenu(state).close();
	assert.equal(state.closed, 'right');
});
