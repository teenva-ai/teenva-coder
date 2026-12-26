/** The letters of a column. Columns count from 0. */
export function columnName(index) {
	return String.fromCharCode(65 + index);
}

/** The column for letters such as 'C' or 'AB'. */
export function columnIndex(name) {
	let index = 0;
	for (const letter of name) {
		index = index * 26 + letter.charCodeAt(0) - 64;
	}
	return index - 1;
}
