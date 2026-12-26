export function toCsv(columns, rows) {
	const lines = rows.map(row => columns.map(({ key }) => row[key] ?? '').join(';'));
	return [columns.map(({ title }) => title).join(';'), ...lines].join('\n');
}
