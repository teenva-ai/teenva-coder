export function trackOrders(bus, orders) {
	const update = status => ({ orderId }) => {
		orders.get(orderId).status = status;
	};
	bus.on('order:settled', update('paid'));
	bus.on('order:refunded', update('refunded'));
}
