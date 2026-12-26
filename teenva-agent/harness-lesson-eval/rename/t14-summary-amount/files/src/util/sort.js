export function sortBy(key, { descending = false } = {}) {
	const direction = descending ? -1 : 1;
	return (a, b) => (a[key] > b[key] ? direction : a[key] < b[key] ? -direction : 0);
}
