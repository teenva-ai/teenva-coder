import test from 'node:test';
import assert from 'node:assert/strict';
import { openDialog } from '../src/dialogs.js';
import { Emitter } from '../src/emitter.js';
import { runWhenReady } from '../src/startup.js';
import { createStore } from '../src/store.js';

test('on, off and count', () => {
	const events = new Emitter();
	const seen = [];
	const stop = events.on('x', value => seen.push(value));
	events.emit('x', 1);
	stop();
	events.emit('x', 2);
	assert.deepEqual(seen, [1]);
	assert.equal(events.count('x'), 0);
});

test('a startup task runs once', () => {
	const events = new Emitter();
	const done = runWhenReady(events, { load: () => {} });
	events.emit('ready');
	events.emit('ready');
	assert.deepEqual(done, ['load']);
});

test('a parent dialog closes its child', () => {
	const events = new Emitter();
	const log = [];
	const child = { name: 'child', close: () => log.push('child closed') };
	openDialog(events, 'parent', log, child);
	events.on('close', child.close);
	events.emit('close');
	assert.deepEqual(log, ['child closed by parent', 'parent closed']);
});

test('store changes', () => {
	const store = createStore({ a: 1 });
	const seen = [];
	store.subscribe(state => seen.push(state));
	store.set({ b: 2 });
	assert.deepEqual(seen, [{ a: 1, b: 2 }]);
});
