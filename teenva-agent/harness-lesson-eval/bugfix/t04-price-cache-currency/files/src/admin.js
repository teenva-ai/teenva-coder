import { priceCache } from './cache.js';
import { saveProduct, saveRate } from './catalog.js';

export function updateProduct(sku, changes) {
	saveProduct(sku, changes);
	priceCache.delete(sku);
}

export function updateRate(currency, rate) {
	saveRate(currency, rate);
	priceCache.clear();
}
