import { Emitter } from './emitter.js';

export function createStore(initial) {
	const events = new Emitter();
	let state = initial;
	return {
		get: () => state,
		set(changes) {
			state = { ...state, ...changes };
			events.emit('change', state);
		},
		subscribe: listener => events.on('change', listener),
	};
}
