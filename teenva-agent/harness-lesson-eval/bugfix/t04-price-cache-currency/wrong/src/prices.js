import { priceCache } from './cache.js';
import { findProduct, rateOf } from './catalog.js';

/** The price in cents of the given currency. */
export function getPrice(sku, currency = 'EUR') {
	const key = `${sku}:${currency}`;
	const cached = priceCache.get(key);
	if (cached !== undefined) {
		return cached;
	}
	const price = Math.round(findProduct(sku).eurCents * rateOf(currency));
	priceCache.set(key, price);
	return price;
}
