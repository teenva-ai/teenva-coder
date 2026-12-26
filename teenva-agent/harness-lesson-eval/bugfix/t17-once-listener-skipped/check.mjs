import assert from 'node:assert/strict';
import { Emitter } from './src/emitter.js';
import { runWhenReady } from './src/startup.js';

let events = new Emitter();
let seen = [];
const add = name => () => seen.push(name);
events.once('ready', add('a'));
events.once('ready', add('b'));
events.on('ready', add('c'));
events.once('ready', add('d'));
events.emit('ready');
assert.deepEqual(seen, ['a', 'b', 'c', 'd']);
events.emit('ready');
assert.deepEqual(seen, ['a', 'b', 'c', 'd', 'c']);
assert.equal(events.count('ready'), 1);

const done = runWhenReady(events, { x: () => {}, y: () => {}, z: () => {} });
events.emit('ready');
assert.deepEqual(done, ['x', 'y', 'z']);

for (const method of ['on', 'once']) {
	events = new Emitter();
	seen = [];
	const later = add('later');
	events.on('go', () => {
		seen.push('first');
		events.off('go', later);
	});
	events[method]('go', later);
	events.on('go', add('last'));
	events.emit('go');
	assert.deepEqual(seen, ['first', 'last']);
}

events = new Emitter();
seen = [];
const self = () => {
	seen.push('self');
	events.off('go', self);
};
events.on('go', self);
events.on('go', add('next'));
events.emit('go');
assert.deepEqual(seen, ['self', 'next']);
