/** Splits one record into its fields. */
export function splitFields(record) {
	const fields = [];
	let field = '';
	let quoted = false;
	for (const char of record) {
		if (char === '"') {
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
