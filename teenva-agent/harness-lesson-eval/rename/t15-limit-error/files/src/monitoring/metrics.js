export function countError(metrics, error) {
	const name = `errors.${error.name}`;
	metrics.set(name, (metrics.get(name) ?? 0) + 1);
}
