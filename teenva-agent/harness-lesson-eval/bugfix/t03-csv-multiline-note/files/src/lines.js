/** Splits CSV text into records, without the line ends. */
export function splitRecords(text) {
	return text.split(/\r?\n/);
}
