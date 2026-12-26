import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCell } from '../src/cells.js';
import { columnIndex, columnName } from '../src/columns.js';
import { expandRange } from '../src/range.js';
import { createSheet } from '../src/sheet.js';

test('letters', () => {
	assert.equal(columnName(0), 'A');
	assert.equal(columnName(25), 'Z');
	assert.equal(columnIndex('AB'), 27);
});

test('cells', () => {
	assert.deepEqual(parseCell('C12'), { row: 11, column: 2 });
	assert.throws(() => parseCell('12C'), /invalid cell/);
});

test('ranges', () => {
	assert.deepEqual(expandRange('A1:B2'), ['A1', 'B1', 'A2', 'B2']);
	assert.deepEqual(expandRange('Y1:AB1'), ['Y1', 'Z1', 'AA1', 'AB1']);
});

test('a single cell is a range', () => {
	assert.deepEqual(expandRange('B7'), ['B7']);
});

test('a sum', () => {
	const sheet = createSheet([[1, 2, 'x'], [3, 4, 5]]);
	assert.equal(sheet.get('C2'), 5);
	assert.equal(sheet.sum('A1:C2'), 15);
});
