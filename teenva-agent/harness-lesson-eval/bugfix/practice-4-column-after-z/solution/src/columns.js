/** The letters of a column. Columns count from 0. */
export function columnName(index) {
	const letter = String.fromCharCode(65 + (index % 26));
	return index < 26 ? letter : columnName(Math.floor(index / 26) - 1) + letter;
}

/** The column for letters such as 'C' or 'AB'. */
export function columnIndex(name) {
	let index = 0;
	for (const letter of name) {
		index = index * 26 + letter.charCodeAt(0) - 64;
	}
	return index - 1;
}
