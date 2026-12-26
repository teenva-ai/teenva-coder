import { cellName, parseCell } from './cells.js';

/** All cell names of a range such as 'A1:B2', row by row. */
export function expandRange(range) {
	const [first, last = first] = range.split(':').map(parseCell);
	const names = [];
	for (let row = first.row; row <= last.row; row++) {
		for (let column = first.column; column <= last.column; column++) {
			names.push(cellName({ row, column }));
		}
	}
	return names;
}
