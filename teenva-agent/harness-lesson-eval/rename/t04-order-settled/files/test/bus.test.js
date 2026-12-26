import test from 'node:test';
import assert from 'node:assert/strict';
import { createBus } from '../src/events/bus.js';

test('delivers events', () => {
	const bus = createBus();
	const seen = [];
	bus.on('order:paid', payload => seen.push(payload));
	bus.emit('order:paid', 1);
	assert.deepEqual(seen, [1]);
	assert.throws(() => bus.on('order:lost', () => {}));
});
