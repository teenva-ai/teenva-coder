const EVENT_BY_STATUS = { paid: 'order:settled', refunded: 'order:refunded' };

export function handleWebhook(bus, body) {
	const { order_id: orderId, status } = JSON.parse(body);
	if (!Object.hasOwn(EVENT_BY_STATUS, status)) return 202;
	bus.emit(EVENT_BY_STATUS[status], { orderId, method: 'card' });
	return 200;
}
