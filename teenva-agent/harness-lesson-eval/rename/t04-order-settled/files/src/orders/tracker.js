export function trackOrders(bus, orders) {
	const update = status => ({ orderId }) => {
		orders.get(orderId).status = status;
	};
	bus.on('order:paid', update('paid'));
	bus.on('order:refunded', update('refunded'));
}
