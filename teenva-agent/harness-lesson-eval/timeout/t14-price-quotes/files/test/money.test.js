import test from 'node:test';
import assert from 'node:assert/strict';
import { toCents } from '../lib/money.js';
import { createRpc } from '../lib/rpc.js';

test('converts decimal strings', () => {
  assert.equal(toCents('12.5'), 1250);
  assert.equal(toCents('7'), 700);
});

test('publishes the request body with a reply address', async () => {
  const sent = [];
  const timers = { setTimeout: fn => setImmediate(fn), clearTimeout: clearImmediate };
  const rpc = createRpc({ subscribe() {}, publish: async (topic, message) => sent.push([topic, message.body, message.replyTo]) }, { timers });
  await assert.rejects(rpc.call('a', { x: 1 }), /timed out/);
  assert.deepEqual(sent, [['a', { x: 1 }, 'pricing.replies']]);
});
