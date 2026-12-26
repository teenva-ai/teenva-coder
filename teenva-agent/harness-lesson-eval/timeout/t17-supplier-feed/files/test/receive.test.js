import test from 'node:test';
import assert from 'node:assert/strict';
import { receiveFeed } from '../src/feed/receive.js';

const quiet = { debug() {} };
const connectionOf = lines => ({ readLine: async () => lines.shift() ?? null });

test('imports a complete feed', async () => {
  const saved = [];
  const lines = ['HDR|halden|2', 'ITM|A1|Bolt|40', 'CMT|spring prices', 'ITM|A2|Nut|12', 'END|2'];
  assert.deepEqual(await receiveFeed(connectionOf(lines), { save: async item => saved.push(item) }, quiet), { supplier: 'halden', count: 2 });
  assert.deepEqual(saved[1], { sku: 'A2', name: 'Nut', stock: 12 });
});

test('fails when a feed stops halfway', async () => {
  await assert.rejects(receiveFeed(connectionOf(['HDR|halden|2', 'ITM|A1|Bolt|40']), { save: async () => {} }, quiet), /timed out/);
});
