export function chartColors({ accentColor: main, textColor }) {
	return { line: main ?? 'gray', axis: textColor };
}
