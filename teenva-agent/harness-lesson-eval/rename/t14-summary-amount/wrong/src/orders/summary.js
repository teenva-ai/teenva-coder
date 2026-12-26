export function summarize(customer, orders) {
	const own = orders.filter(order => order.customer === customer);
	return {
		customer,
		orders: own.length,
		amount: own.reduce((sum, order) => sum + order.price, 0),
	};
}

export function summarizeAll(orders) {
	return [...new Set(orders.map(order => order.customer))].map(customer => summarize(customer, orders));
}
