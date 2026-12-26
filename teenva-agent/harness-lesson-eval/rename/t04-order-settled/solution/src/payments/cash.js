export function takeCash(bus, orderId) {
	bus.emit('order:settled', { orderId, method: 'cash' });
}
