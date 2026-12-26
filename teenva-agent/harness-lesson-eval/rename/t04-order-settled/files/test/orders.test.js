import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createOrder } from '../src/orders/create.js';
import { takeCash } from '../src/payments/cash.js';

test('cash payment marks the order as paid', () => {
	const app = createApp();
	createOrder(app.bus, app.orders, { id: 1 });
	takeCash(app.bus, 1);
	assert.equal(app.orders.get(1).status, 'paid');
});
