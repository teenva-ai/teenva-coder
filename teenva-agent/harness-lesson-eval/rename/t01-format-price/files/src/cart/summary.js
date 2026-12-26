import { formatPrice } from '../format/price.js';

export function cartSummary(items) {
	const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
	return `${items.length} items, ${formatPrice(total)}`;
}
