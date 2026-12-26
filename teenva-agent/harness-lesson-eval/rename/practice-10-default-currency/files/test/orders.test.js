import test from 'node:test';
import assert from 'node:assert/strict';
import { createOrder } from '../src/orders/create.js';
import { formatOrder } from '../src/orders/format.js';

test('creates an order', () => {
	assert.equal(formatOrder(createOrder('tea', 2, {})), '2 x tea: 10 USD');
});
