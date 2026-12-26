import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInvoice } from '../src/invoice.js';
import { refundAmount } from '../src/refund.js';
import { printInvoice } from '../src/print.js';

const item = (name, unitPrice, quantity = 1) => ({ name, unitPrice, quantity });

test('an invoice without a discount', () => {
	const invoice = buildInvoice([item('pen', 150, 2), item('pad', 400)]);
	assert.equal(invoice.total, 700);
	assert.equal(invoice.discountTotal, 0);
});

test('the discount is spread by value', () => {
	const invoice = buildInvoice([item('desk', 9000), item('lamp', 1000)], { discount: 500 });
	assert.deepEqual(invoice.lines.map(line => line.discount), [450, 50]);
	assert.equal(refundAmount(invoice, ['lamp']), 950);
});

test('a free gift costs nothing', () => {
	const invoice = buildInvoice([item('a', 1000), item('b', 1000), item('c', 1000), item('sticker', 0)], { discount: 100 });
	assert.equal(invoice.lines[3].net, 0);
});

test('a discount is never larger than the order', () => {
	assert.equal(buildInvoice([item('pen', 150)], { discount: 900 }).total, 0);
});

test('printing', () => {
	assert.equal(printInvoice(buildInvoice([item('pen', 150, 2)], { discount: 30 })), '2 x pen  2.70\nDiscount  -0.30\nTotal  2.70');
});
