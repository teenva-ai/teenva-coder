import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransfers } from '../src/transfers.js';

function setup(levels) {
  const clock = { now: () => Date.now(), sleep: () => new Promise(resolve => setImmediate(resolve)) };
  const stock = {
    read: async (site, sku) => levels[`${site}/${sku}`] ?? 0,
    write: async (site, sku, value) => { levels[`${site}/${sku}`] = value; },
  };
  return createTransfers({ stock, clock, ledgerApi: { append: async () => {} } });
}

test('moves stock between two sites', async () => {
  const levels = { 'oslo/K1': 10 };
  await setup(levels).move({ from: 'oslo', to: 'bergen', sku: 'K1', quantity: 4 });
  assert.deepEqual(levels, { 'oslo/K1': 6, 'bergen/K1': 4 });
});

test('refuses to move more than there is', async () => {
  await assert.rejects(setup({ 'oslo/K1': 1 }).move({ from: 'oslo', to: 'bergen', sku: 'K1', quantity: 4 }), /only 1/);
});
