export function createOrder(bus, orders, order) {
	orders.set(order.id, { ...order, status: 'open' });
	bus.emit('order:created', { orderId: order.id });
}
