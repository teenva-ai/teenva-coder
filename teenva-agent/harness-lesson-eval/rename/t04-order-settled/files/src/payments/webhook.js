const HANDLED = new Set(['paid', 'refunded']);

export function handleWebhook(bus, body) {
	const { order_id: orderId, status } = JSON.parse(body);
	if (!HANDLED.has(status)) return 202;
	bus.emit(`order:${status}`, { orderId, method: 'card' });
	return 200;
}
