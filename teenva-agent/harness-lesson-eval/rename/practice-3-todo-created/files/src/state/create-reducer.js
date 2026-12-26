export function createReducer(slice, initial, handlers) {
	const byType = new Map();
	for (const [name, handler] of Object.entries(handlers)) byType.set(`${slice}/${name}`, handler);
	return (state = initial, action) => byType.get(action.type)?.(state, action) ?? state;
}
