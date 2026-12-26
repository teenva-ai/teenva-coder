/** Keeps the first contact for each name, ignoring case. */
export function dedupe(contacts) {
	const seen = new Set();
	return contacts.filter(contact => {
		const key = contact.name.toLowerCase();
		if (seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	});
}
