import * as services from '../services/factories.js';

export function previewMessage(to, text) {
	const channel = services.createNotifier({ clock: services.createClock() });
	channel.send(to, text);
	return channel.sent[0];
}
