import { getPrice } from './prices.js';

export function cartTotal(items, currency) {
	return items.reduce((total, item) => total + getPrice(item.sku, currency) * item.quantity, 0);
}
