import { createBus } from './events/bus.js';
import { trackOrders } from './orders/tracker.js';
import { connectOutbox } from './mail/outbox.js';

export function createApp() {
	const app = { bus: createBus(), orders: new Map(), sent: [] };
	trackOrders(app.bus, app.orders);
	connectOutbox(app.bus, app.sent);
	return app;
}
