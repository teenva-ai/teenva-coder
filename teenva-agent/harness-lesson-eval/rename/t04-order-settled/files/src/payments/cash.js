export function takeCash(bus, orderId) {
	bus.emit('order:paid', { orderId, method: 'cash' });
}
