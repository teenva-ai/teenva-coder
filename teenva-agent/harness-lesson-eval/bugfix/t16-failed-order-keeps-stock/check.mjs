import assert from 'node:assert/strict';
import { cancelOrder, placeOrder } from './src/orders.js';
import { available, createStock } from './src/stock.js';

const level = stock => [available(stock, 'pen'), available(stock, 'mug')];
function refused(lines) {
	const stock = createStock({ pen: 10, mug: 3 });
	assert.throws(() => placeOrder(stock, lines), /not enough/);
	assert.deepEqual(level(stock), [10, 3]);
}
refused([{ sku: 'pen', quantity: 2 }, { sku: 'mug', quantity: 5 }]);
refused([{ sku: 'mug', quantity: 2 }, { sku: 'mug', quantity: 2 }]);
refused([{ sku: 'gift-set', quantity: 3 }, { sku: 'pen', quantity: 5 }]);
refused([{ sku: 'pen', quantity: 1 }, { sku: 'hat', quantity: 1 }]);
const stock = createStock({ pen: 10, mug: 3 });
const order = placeOrder(stock, [{ sku: 'mug', quantity: 1 }, { sku: 'gift-set', quantity: 2 }]);
assert.deepEqual(level(stock), [6, 0]);
cancelOrder(stock, order);
assert.deepEqual(level(stock), [10, 3]);
