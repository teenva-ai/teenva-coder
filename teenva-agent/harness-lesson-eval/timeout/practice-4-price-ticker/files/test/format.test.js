import test from 'node:test';
import assert from 'node:assert/strict';
import { formatQuote } from '../src/format.js';

test('shows the change in percent', () => {
  assert.equal(formatQuote('metals', { symbol: 'CU', price: 110, previous: 100 }), 'metals:CU 110.00 +10.0%');
});
