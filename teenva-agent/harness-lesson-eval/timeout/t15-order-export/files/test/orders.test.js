import test from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/db/pool.js';
import { exportOrders } from '../src/orders/export.js';
import { previewOrders } from '../src/orders/preview.js';

function setup(count) {
  let t = 0;
  const open = () => ({
    query: async () => {
      const left = Array.from({ length: count }, (_, id) => ({ id, customer: `c, ${id}`, cents: 100 }));
      return { read: async size => left.splice(0, size) };
    },
  });
  return createPool({ open, clock: { now: () => t, sleep: async ms => { t += ms; } } });
}

test('exports all orders of a day', async () => {
  const pool = setup(35);
  const lines = [];
  assert.equal(await exportOrders(pool, '2026-01-01', async line => lines.push(line)), 35);
  assert.equal(lines[1], '0,"c, 0",100\n');
  assert.deepEqual(pool.stats(), { total: 1, idle: 1 });
});

test('previews the first orders', async () => {
  assert.equal((await previewOrders(setup(35), '2026-01-01')).length, 20);
});
