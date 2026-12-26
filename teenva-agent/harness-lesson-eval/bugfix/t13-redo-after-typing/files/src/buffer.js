export function insert(state, text) {
	return {
		text: state.text.slice(0, state.cursor) + text + state.text.slice(state.cursor),
		cursor: state.cursor + text.length,
	};
}

export function eraseBefore(state, count) {
	const start = Math.max(0, state.cursor - count);
	return { text: state.text.slice(0, start) + state.text.slice(state.cursor), cursor: start };
}
