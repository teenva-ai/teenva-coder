import { priceCache } from './cache.js';
import { findProduct, rateOf } from './catalog.js';

/** The price in cents of the given currency. */
export function getPrice(sku, currency = 'EUR') {
	const cached = priceCache.get(sku);
	if (cached !== undefined) {
		return cached;
	}
	const price = Math.round(findProduct(sku).eurCents * rateOf(currency));
	priceCache.set(sku, price);
	return price;
}
