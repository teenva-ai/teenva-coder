import { columnIndex, columnName } from './columns.js';

/** `{ row: 0, column: 1 }` is B1. */
export function cellName({ row, column }) {
	return `${columnName(column)}${row + 1}`;
}

export function parseCell(name) {
	const match = /^([A-Z]+)([1-9]\d*)$/.exec(name);
	if (!match) {
		throw new Error(`invalid cell: ${name}`);
	}
	return { row: Number(match[2]) - 1, column: columnIndex(match[1]) };
}
