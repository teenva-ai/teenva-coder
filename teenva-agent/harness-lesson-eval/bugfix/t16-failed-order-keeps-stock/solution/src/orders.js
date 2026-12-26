import { partsOf } from './bundles.js';
import { putBack, take } from './stock.js';

let nextId = 1;

/** Takes everything on the order out of the stock. Throws when the order cannot be delivered completely. */
export function placeOrder(stock, lines) {
	const parts = lines.flatMap(partsOf);
	const taken = [];
	try {
		for (const part of parts) {
			take(stock, part.sku, part.quantity);
			taken.push(part);
		}
	} catch (error) {
		for (const part of taken) {
			putBack(stock, part.sku, part.quantity);
		}
		throw error;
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
