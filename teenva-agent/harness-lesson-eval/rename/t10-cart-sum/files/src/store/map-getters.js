export function mapGetters(store, names) {
	const mapped = {};
	for (const name of names) {
		Object.defineProperty(mapped, name, { get: () => store.get(name), enumerable: true });
	}
	return mapped;
}
