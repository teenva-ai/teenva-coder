export function pageOf(rows, number, size) {
	return { rows: rows.slice((number - 1) * size, number * size), number, total: rows.length };
}
