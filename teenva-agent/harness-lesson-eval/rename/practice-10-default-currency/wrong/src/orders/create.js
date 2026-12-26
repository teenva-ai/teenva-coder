import { findProduct } from '../catalog/products.js';

export function createOrder(id, count, settings) {
	const { price, defaultCurrency } = findProduct(id, settings);
	return { id, count, total: price * count, defaultCurrency };
}
