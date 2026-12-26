const TEXTS = {
	'order:created': 'We received your order',
	'order:settled': 'Thank you for your payment',
	'order:refunded': 'Your money is on its way',
};

export function connectOutbox(bus, sent) {
	for (const [event, text] of Object.entries(TEXTS)) {
		bus.on(event, ({ orderId }) => sent.push(`${orderId}: ${text}`));
	}
}
