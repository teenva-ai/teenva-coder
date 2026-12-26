export const EVENTS = ['order:created', 'order:settled', 'order:refunded'];

export function createBus() {
	const handlers = new Map(EVENTS.map(name => [name, []]));
	return {
		on(name, handler) {
			if (!handlers.has(name)) throw new Error(`unknown event ${name}`);
			handlers.get(name).push(handler);
		},
		emit(name, payload) {
			for (const handler of handlers.get(name) ?? []) handler(payload);
		},
	};
}
