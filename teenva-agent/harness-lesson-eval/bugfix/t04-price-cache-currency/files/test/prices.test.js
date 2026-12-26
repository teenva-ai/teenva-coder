import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { priceCache } from '../src/cache.js';
import { getPrice } from '../src/prices.js';
import { updateProduct, updateRate } from '../src/admin.js';
import { cartTotal } from '../src/cart.js';

beforeEach(() => {
	priceCache.clear();
});

test('a price in one currency', () => {
	assert.equal(getPrice('mug', 'USD'), 1100);
	assert.equal(getPrice('mug', 'USD'), 1100);
});

test('a cart total', () => {
	assert.equal(cartTotal([{ sku: 'mug', quantity: 2 }, { sku: 'pen', quantity: 1 }], 'GBP'), 1760);
});

test('a new product price is used at once', () => {
	assert.equal(getPrice('cap'), 1500);
	updateProduct('cap', { eurCents: 1800 });
	assert.equal(getPrice('cap'), 1800);
});

test('a new rate is used at once', () => {
	assert.equal(getPrice('pen', 'GBP'), 160);
	updateRate('GBP', 0.9);
	assert.equal(getPrice('pen', 'GBP'), 180);
});

test('an unknown product', () => {
	assert.throws(() => getPrice('hat'), /unknown product/);
});
