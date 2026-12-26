export function chartColors({ highlightColor: main, textColor }) {
	return { line: main ?? 'gray', axis: textColor };
}
