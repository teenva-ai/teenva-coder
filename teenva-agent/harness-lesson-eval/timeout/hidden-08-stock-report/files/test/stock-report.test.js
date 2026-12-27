import test from 'node:test';
import assert from 'node:assert/strict';
import { stockReport } from '../src/stock-report.js';

test('adds up the rows of a warehouse', async () => {
  const openSession = async () => ({ query: async () => [{ quantity: 2 }, { quantity: 3 }], close: async () => {} });
  assert.equal((await stockReport('K1', { openSession })).bern, 5);
});
