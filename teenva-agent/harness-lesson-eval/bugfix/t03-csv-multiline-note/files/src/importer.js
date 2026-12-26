import { splitRecords } from './lines.js';
import { splitFields } from './fields.js';

/** Reads contacts from CSV text. The first record holds the column names. Empty records are skipped. */
export function importContacts(text) {
	const records = splitRecords(text).filter(record => record.trim() !== '');
	if (records.length === 0) {
		return [];
	}
	const columns = splitFields(records[0]).map(name => name.trim().toLowerCase());
	return records.slice(1).map(record => {
		const fields = splitFields(record);
		return Object.fromEntries(columns.map((column, index) => [column, fields[index] ?? '']));
	});
}
