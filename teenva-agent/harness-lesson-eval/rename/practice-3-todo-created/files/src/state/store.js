import { activity } from './activity.js';
import { todos } from './todos.js';

export function createStore(middleware = []) {
	const state = { todos: todos(undefined, {}), activity: activity(undefined, {}) };
	return {
		state,
		dispatch(action) {
			state.todos = todos(state.todos, action);
			state.activity = activity(state.activity, action);
			for (const run of middleware) run(action, state);
		},
	};
}
