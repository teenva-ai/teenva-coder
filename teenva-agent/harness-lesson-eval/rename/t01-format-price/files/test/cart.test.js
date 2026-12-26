import test from 'node:test';
import assert from 'node:assert/strict';
import { cartSummary } from '../src/cart/summary.js';

test('sums the cart', () => {
	assert.equal(cartSummary([{ price: 500, quantity: 2 }, { price: 99, quantity: 1 }]), '2 items, $10.99');
});
