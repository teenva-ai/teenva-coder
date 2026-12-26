import assert from 'node:assert/strict';
import { columnIndex, columnName } from './src/columns.js';
import { expandRange } from './src/range.js';

for (const [index, name] of [[0, 'A'], [25, 'Z'], [26, 'AA'], [51, 'AZ'], [52, 'BA'], [701, 'ZZ'], [702, 'AAA'], [999, 'ALL']]) {
	assert.equal(columnName(index), name);
	assert.equal(columnIndex(name), index);
}
assert.deepEqual(expandRange('Z1:AA2'), ['Z1', 'AA1', 'Z2', 'AA2']);
