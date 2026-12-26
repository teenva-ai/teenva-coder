import test from 'node:test';
import assert from 'node:assert/strict';
import { pageOf } from '../src/paging/page.js';

test('cuts a page', () => {
	assert.deepEqual(pageOf([1, 2, 3], 2, 2), { rows: [3], number: 2, amount: 3 });
});
