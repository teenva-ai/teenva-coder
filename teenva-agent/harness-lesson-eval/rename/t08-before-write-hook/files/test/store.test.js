import test from 'node:test';
import assert from 'node:assert/strict';
import { createManager } from '../src/plugins/manager.js';
import { createStore } from '../src/notes/store.js';

test('saves and removes a note', () => {
	const store = createStore(createManager());
	store.save({ id: 1, text: 'hi' });
	assert.equal(store.notes.get(1).text, 'hi');
	store.remove({ id: 1, text: 'hi' });
	assert.equal(store.notes.size, 0);
});
