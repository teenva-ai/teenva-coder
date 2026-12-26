export function createStock(quantities) {
	return new Map(Object.entries(quantities));
}

export function available(stock, sku) {
	return stock.get(sku) ?? 0;
}

export function take(stock, sku, quantity) {
	if (available(stock, sku) < quantity) {
		throw new Error(`not enough ${sku}`);
	}
	stock.set(sku, available(stock, sku) - quantity);
}

export function putBack(stock, sku, quantity) {
	stock.set(sku, available(stock, sku) + quantity);
}
