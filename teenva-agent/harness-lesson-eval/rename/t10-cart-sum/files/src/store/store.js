import { getters } from './getters.js';

export function createStore(state) {
	return {
		state,
		get(name) {
			return getters[name]?.(state);
		},
		add(list, item) {
			state[list].push(item);
		},
	};
}
