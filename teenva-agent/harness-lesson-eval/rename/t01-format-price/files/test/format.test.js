import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPrice, formatDate, formatWeight } from '../src/format/index.js';

test('formats values', () => {
	assert.equal(formatPrice(1250), '$12.50');
	assert.equal(formatDate('2026-03-04T10:00:00Z'), '04.03.2026');
	assert.equal(formatWeight(1500), '1.5 kg');
});
