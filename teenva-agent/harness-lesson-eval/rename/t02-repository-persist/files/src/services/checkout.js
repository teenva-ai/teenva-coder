export function closeOrder(orders, id) {
	const { save } = orders;
	const order = orders.load(id);
	return save.call(orders, { ...order, closed: true });
}
