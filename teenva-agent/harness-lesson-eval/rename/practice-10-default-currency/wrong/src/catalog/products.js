import { readFileSync } from 'node:fs';

const products = JSON.parse(readFileSync(new URL('../../data/products.json', import.meta.url), 'utf8'));

export function findProduct(id, settings) {
	const product = products.find(entry => entry.id === id);
	return { defaultCurrency: settings.defaultCurrency, ...product };
}
