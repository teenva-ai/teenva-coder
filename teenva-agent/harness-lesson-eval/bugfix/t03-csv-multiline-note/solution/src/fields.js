/** Splits one record into its fields. */
export function splitFields(record) {
	const fields = [];
	let field = '';
	let quoted = false;
	for (let i = 0; i < record.length; i++) {
		const char = record[i];
		if (char === '"' && quoted && record[i + 1] === '"') {
			field += '"';
			i++;
		} else if (char === '"') {
			quoted = !quoted;
		} else if (char === ',' && !quoted) {
			fields.push(field);
			field = '';
		} else {
			field += char;
		}
	}
	fields.push(field);
	return fields;
}
