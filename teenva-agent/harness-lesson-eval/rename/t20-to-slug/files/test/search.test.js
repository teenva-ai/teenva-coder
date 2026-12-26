import test from 'node:test';
import assert from 'node:assert/strict';
import { searchIndex } from '../packages/web/src/search.js';

test('indexes titles', () => {
	assert.deepEqual(searchIndex(['Big News']), { 'big-news': 'Big News' });
});
