import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSettings } from '../src/settings.js';

test('regions override the defaults', () => {
	assert.equal(loadSettings().defaultCurrency, 'EUR');
	assert.equal(loadSettings('uk').defaultCurrency, 'GBP');
});
