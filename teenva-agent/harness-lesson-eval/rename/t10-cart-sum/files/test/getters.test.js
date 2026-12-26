import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store/store.js';
import { shippingCost } from '../src/checkout/shipping.js';

test('adds up the cart', () => {
	const store = createStore({ cart: [{ price: 20, count: 2 }], wishlist: [] });
	assert.equal(store.get('cartTotal'), 40);
	assert.equal(shippingCost(store), 5);
});
