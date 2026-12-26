export function createHandlers(state) {
	return {
		rememberCookies: () => { state.cookies = true; },
		applyFilters: side => { state.filters = side; },
		countHelp: () => { state.help = (state.help ?? 0) + 1; },
	};
}
