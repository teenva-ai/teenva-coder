import * as middleware from './index.js';

export function chain(names, page) {
	const steps = names.map(name => middleware[name]).filter(step => typeof step === 'function');
	return request => {
		for (const step of steps) {
			const refused = step(request);
			if (refused) return refused;
		}
		return { status: 200, body: page(request) };
	};
}
