import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../src/orders/summary.js';

test('adds up the orders of a customer', () => {
	const orders = [{ customer: 'a', price: 5 }, { customer: 'b', price: 7 }, { customer: 'a', price: 6 }];
	assert.deepEqual(summarize('a', orders), { customer: 'a', orders: 2, amount: 11 });
});
