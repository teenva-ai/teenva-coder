/** Splits CSV text into records, without the line ends. */
export function splitRecords(text) {
	const records = [];
	let record = '';
	let quoted = false;
	for (const char of text) {
		if (char === '"') {
			quoted = !quoted;
		}
		if (char === '\n' && !quoted) {
			records.push(record.replace(/\r$/, ''));
			record = '';
		} else {
			record += char;
		}
	}
	records.push(record);
	return records;
}
