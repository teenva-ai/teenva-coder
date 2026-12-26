import test from 'node:test';
import assert from 'node:assert/strict';
import { cancelOrder, placeOrder } from '../src/orders.js';
import { createStock } from '../src/stock.js';

const contents = stock => Object.fromEntries(stock);

test('an order takes stock', () => {
	const stock = createStock({ pen: 10, mug: 3 });
	assert.equal(placeOrder(stock, [{ sku: 'pen', quantity: 4 }]).status, 'placed');
	assert.deepEqual(contents(stock), { pen: 6, mug: 3 });
});

test('a bundle takes its parts', () => {
	const stock = createStock({ pen: 10, mug: 3 });
	placeOrder(stock, [{ sku: 'gift-set', quantity: 2 }]);
	assert.deepEqual(contents(stock), { pen: 6, mug: 1 });
});

test('a cancelled order goes back', () => {
	const stock = createStock({ pen: 10, pad: 1 });
	const order = placeOrder(stock, [{ sku: 'desk-set', quantity: 1 }]);
	assert.equal(cancelOrder(stock, order).status, 'cancelled');
	assert.deepEqual(contents(stock), { pen: 10, pad: 1 });
});

test('a product on several lines', () => {
	const stock = createStock({ pen: 10, mug: 3 });
	placeOrder(stock, [{ sku: 'mug', quantity: 1 }, { sku: 'gift-set', quantity: 2 }]);
	assert.deepEqual(contents(stock), { pen: 6, mug: 0 });
	const full = createStock({ pen: 10, mug: 3 });
	assert.throws(() => placeOrder(full, [{ sku: 'mug', quantity: 2 }, { sku: 'gift-set', quantity: 2 }]), /not enough mug/);
	assert.deepEqual(contents(full), { pen: 10, mug: 3 });
});
