export function closeOrder(orders, id) {
	const { persist } = orders;
	const order = orders.load(id);
	return persist.call(orders, { ...order, closed: true });
}
