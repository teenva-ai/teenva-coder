const bundles = {
	'gift-set': [{ sku: 'mug', quantity: 1 }, { sku: 'pen', quantity: 2 }],
	'desk-set': [{ sku: 'pen', quantity: 3 }, { sku: 'pad', quantity: 1 }],
};

/** The products that have to be packed for one order line. */
export function partsOf(line) {
	const parts = bundles[line.sku] ?? [{ sku: line.sku, quantity: 1 }];
	return parts.map(part => ({ sku: part.sku, quantity: part.quantity * line.quantity }));
}
