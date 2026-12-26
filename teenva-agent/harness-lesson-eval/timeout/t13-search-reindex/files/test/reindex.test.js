import test from 'node:test';
import assert from 'node:assert/strict';
import { reindex } from '../src/reindex.js';
import { readEnv } from '../src/env.js';

test('sends products in bulk and waits for the shards', async () => {
  let t = 0;
  const clock = { now: () => t, sleep: async ms => { t += ms; } };
  const shards = Array.from({ length: Number(readEnv('search').SEARCH_SHARDS) }, (_, i) => i);
  const sent = [];
  const cluster = {
    bulk: async (index, rows) => sent.push(rows.length),
    refresh: async () => 'r1',
    confirmations: async () => shards,
  };
  const result = await reindex(Array.from({ length: 450 }, (_, id) => ({ id })), { cluster, clock });
  assert.equal(result.products, 450);
  assert.deepEqual(sent, [200, 200, 50]);
});
