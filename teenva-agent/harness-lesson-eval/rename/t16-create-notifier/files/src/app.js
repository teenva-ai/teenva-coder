import * as actions from './actions/index.js';
import { createContainer } from './container.js';

export function createApp(overrides) {
	const container = createContainer(overrides);
	return {
		run: (action, ...args) => actions[action](container.services, ...args),
		outbox: () => container.resolve('mailer')?.sent ?? [],
	};
}
