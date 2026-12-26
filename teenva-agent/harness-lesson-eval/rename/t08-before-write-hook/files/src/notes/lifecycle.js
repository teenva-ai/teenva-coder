export function withHooks(manager, [before, after], work) {
	return note => {
		const prepared = manager.call(before, note);
		work(prepared);
		manager.call(after, prepared);
		return prepared;
	};
}
