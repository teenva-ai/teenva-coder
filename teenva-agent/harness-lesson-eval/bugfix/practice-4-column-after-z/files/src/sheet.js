import { cellName } from './cells.js';
import { expandRange } from './range.js';

export function createSheet(rows) {
	const cells = new Map();
	rows.forEach((values, row) => values.forEach((value, column) => cells.set(cellName({ row, column }), value)));
	return {
		get: name => cells.get(name),
		sum: range => expandRange(range).reduce((total, name) => total + (Number(cells.get(name)) || 0), 0),
	};
}
