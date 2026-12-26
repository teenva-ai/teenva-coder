import test from 'node:test';
import assert from 'node:assert/strict';
import { todos } from '../src/state/todos.js';

test('adds a todo', () => {
	assert.deepEqual(todos([], { type: 'todo/created', text: 'tea' }), [{ text: 'tea', done: false }]);
	assert.deepEqual(todos([], { type: 'other' }), []);
});
