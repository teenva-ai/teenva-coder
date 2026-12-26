async function priceList(products) {
	const format = await import('../src/format/index.js');
	return products.map(({ name, price }) => `${name};${format.formatMoney(price)}`).join('\n');
}

module.exports = { priceList };
