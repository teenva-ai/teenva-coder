export function truncate(text, length = 12) {
	return text.length > length ? text.slice(0, length) : text;
}

export function trim(text) {
	return text.trim();
}
