function quote(value) {
	const text = String(value ?? '');
	return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Writes contacts as CSV text that `importContacts` can read back. */
export function exportContacts(contacts, columns) {
	const rows = contacts.map(contact => columns.map(column => quote(contact[column])).join(','));
	return [columns.join(','), ...rows].join('\n') + '\n';
}
