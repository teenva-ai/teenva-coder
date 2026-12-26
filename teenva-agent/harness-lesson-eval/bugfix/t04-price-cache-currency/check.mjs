import assert from 'node:assert/strict';
import { getPrice } from './src/prices.js';
import { updateProduct, updateRate } from './src/admin.js';
import { cartTotal } from './src/cart.js';

assert.equal(getPrice('mug', 'EUR'), 1000);
assert.equal(getPrice('mug', 'USD'), 1100);
assert.equal(getPrice('mug', 'GBP'), 800);
assert.equal(getPrice('mug'), 1000);
updateProduct('mug', { eurCents: 2000 });
assert.equal(getPrice('mug', 'USD'), 2200);
assert.equal(getPrice('mug', 'EUR'), 2000);
assert.equal(getPrice('mug', 'GBP'), 1600);
assert.equal(getPrice('pen', 'USD'), 220);
updateRate('USD', 2);
assert.equal(getPrice('pen', 'USD'), 400);
assert.equal(getPrice('mug', 'USD'), 4000);
assert.equal(cartTotal([{ sku: 'mug', quantity: 1 }, { sku: 'pen', quantity: 2 }], 'EUR'), 2400);
