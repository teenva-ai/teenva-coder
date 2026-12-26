import { allocate } from './allocate.js';
import { sum } from './money.js';

/**
 * Items are `{ name, unitPrice, quantity }` with prices in cents.
 * The discount is spread over the lines so that each line can be refunded on its own.
 */
export function buildInvoice(items, { discount = 0 } = {}) {
	const gross = items.map(item => item.unitPrice * item.quantity);
	const shares = allocate(Math.min(discount, sum(gross)), gross);
	const lines = items.map((item, index) => ({
		name: item.name,
		quantity: item.quantity,
		gross: gross[index],
		discount: shares[index],
		net: gross[index] - shares[index],
	}));
	return {
		lines,
		subtotal: sum(gross),
		discountTotal: sum(lines.map(line => line.discount)),
		total: sum(lines.map(line => line.net)),
	};
}
