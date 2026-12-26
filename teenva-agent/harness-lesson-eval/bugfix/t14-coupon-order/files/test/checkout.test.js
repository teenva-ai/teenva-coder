import test from 'node:test';
import assert from 'node:assert/strict';
import { FREESHIP, SAVE500, TEN, TWENTY } from '../src/catalog.js';
import { checkout } from '../src/checkout.js';
import { receipt } from '../src/receipt.js';

test('a receipt', () => {
	assert.deepEqual(receipt(checkout(6000, [FREESHIP, TEN])), ['Goods 54.00', 'Shipping free', 'Total 54.00', 'You saved 6.00']);
});

test('no coupons', () => {
	assert.deepEqual(checkout(2000), { goods: 2000, shipping: 490, total: 2490, saved: 0 });
});

test('one coupon', () => {
	assert.equal(checkout(2000, [TEN]).goods, 1800);
	assert.equal(checkout(300, [SAVE500]).goods, 0);
});

test('two percentages', () => {
	assert.equal(checkout(10000, [TEN, TWENTY]).goods, 7200);
});

test('free shipping', () => {
	assert.equal(checkout(5200, [FREESHIP]).shipping, 0);
	assert.equal(checkout(4900, [FREESHIP]).shipping, 490);
});

test('free shipping looks at the reduced price', () => {
	assert.equal(checkout(5200, [FREESHIP, SAVE500]).shipping, 490);
	assert.equal(checkout(5200, [TEN, FREESHIP]).shipping, 490);
	assert.equal(checkout(6000, [SAVE500, FREESHIP]).shipping, 0);
});

test('the same coupon twice', () => {
	assert.throws(() => checkout(2000, [TEN, TEN]), /used once/);
});

test('the list of the caller keeps its order', () => {
	const coupons = [TEN, SAVE500];
	checkout(2000, coupons);
	assert.deepEqual(coupons, [TEN, SAVE500]);
});
