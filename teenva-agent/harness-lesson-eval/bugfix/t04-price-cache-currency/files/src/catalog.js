const products = new Map([
	['mug', { name: 'Mug', eurCents: 1000 }],
	['cap', { name: 'Cap', eurCents: 1500 }],
	['pen', { name: 'Pen', eurCents: 200 }],
]);

const rates = new Map([['EUR', 1], ['USD', 1.1], ['GBP', 0.8]]);

export function findProduct(sku) {
	const product = products.get(sku);
	if (!product) {
		throw new Error(`unknown product: ${sku}`);
	}
	return product;
}

export function rateOf(currency) {
	const rate = rates.get(currency);
	if (rate === undefined) {
		throw new Error(`unknown currency: ${currency}`);
	}
	return rate;
}

export function saveProduct(sku, changes) {
	products.set(sku, { ...findProduct(sku), ...changes });
}

export function saveRate(currency, rate) {
	rates.set(currency, rate);
}
