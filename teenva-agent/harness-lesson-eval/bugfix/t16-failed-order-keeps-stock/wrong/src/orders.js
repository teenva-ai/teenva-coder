import { partsOf } from './bundles.js';
import { available, putBack, take } from './stock.js';

let nextId = 1;

/** Takes everything on the order out of the stock. Throws when the order cannot be delivered completely. */
export function placeOrder(stock, lines) {
	const parts = lines.flatMap(partsOf);
	for (const part of parts) {
		if (available(stock, part.sku) < part.quantity) {
			throw new Error(`not enough ${part.sku}`);
		}
	}
	for (const part of parts) {
		take(stock, part.sku, part.quantity);
	}
	return { id: nextId++, lines, parts, status: 'placed' };
}

export function cancelOrder(stock, order) {
	if (order.status === 'cancelled') {
		return order;
	}
	for (const part of order.parts) {
		putBack(stock, part.sku, part.quantity);
	}
	return { ...order, status: 'cancelled' };
}
