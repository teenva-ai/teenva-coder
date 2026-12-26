import test from 'node:test';
import assert from 'node:assert/strict';
import { createManager, HOOKS } from '../src/plugins/manager.js';
import { trim } from '../src/plugins/trim.js';

test('trims the text', () => {
	assert.equal(trim.beforeWrite({ text: ' a ' }).text, 'a');
});

test('has four hooks', () => {
	assert.equal(HOOKS.length, 4);
	assert.equal(createManager().plugins.length, 6);
});
