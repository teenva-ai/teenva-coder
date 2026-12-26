import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store/store.js';
import { fromSnapshot, toSnapshot } from '../src/store/snapshot.js';

test('restores a snapshot', () => {
	const store = createStore({ cart: [{ price: 2, count: 2 }], wishlist: [] });
	const restored = fromSnapshot(toSnapshot(store));
	assert.equal(restored.outdated, false);
	assert.equal(restored.store.get('cartCount'), 1);
});
