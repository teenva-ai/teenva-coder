import assert from 'node:assert/strict';
import { buildInvoice } from './src/invoice.js';

function verify(prices, discount) {
	const invoice = buildInvoice(prices.map((unitPrice, i) => ({ name: `i${i}`, unitPrice, quantity: 1 })), { discount });
	const gross = prices.reduce((a, b) => a + b, 0);
	assert.equal(invoice.discountTotal, discount);
	assert.equal(invoice.total, gross - discount);
	invoice.lines.forEach((line, i) => {
		assert.ok(Number.isInteger(line.discount));
		assert.ok(Math.abs(line.discount - (discount * prices[i]) / gross) < 1, `${prices} ${discount}: line ${i} got ${line.discount}`);
		assert.equal(line.net, prices[i] - line.discount);
	});
}
verify([1000, 1000, 1000], 100);
verify([1000, 1000, 1000, 0], 100);
verify([500, 500, 500, 500, 500, 500, 500], 100);
verify([100, 100, 100, 100, 100, 100], 10);
verify([9000, 1000], 500);
verify([333, 333, 334, 1], 200);
