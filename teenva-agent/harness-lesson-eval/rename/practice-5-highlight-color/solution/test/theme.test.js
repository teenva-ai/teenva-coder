import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTheme } from '../src/theme/load.js';
import { variables } from '../src/theme/variables.js';

test('loads a theme', () => {
	assert.equal(loadTheme('dark').highlightColor, '#fc0');
	assert.equal(variables({ textColor: 'red' }).get('--text-color'), 'red');
});
