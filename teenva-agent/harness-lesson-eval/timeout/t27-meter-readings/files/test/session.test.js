import test from 'node:test';
import assert from 'node:assert/strict';
import { decode, encode } from '../lib/frames.js';
import { syncMeters } from '../bin/sync-meters.js';

test('frames survive a round trip', () => {
  assert.deepEqual(decode(encode('READING', { meter: 'm1', kwh: 4.2 })), { type: 'READING', meter: 'm1', kwh: '4.2' });
});

test('saves readings until the gateway says goodbye', async () => {
  const incoming = ['WELCOME', 'READING meter=m1 kwh=4.5', 'READING meter=m2 kwh=1', 'BYE'];
  const saved = [];
  const link = { send: async () => {}, receive: async () => incoming.shift() ?? null };
  assert.equal(await syncMeters({ connect: async () => link, save: async r => saved.push(r) }), 2);
  assert.deepEqual(saved[0], { meter: 'm1', kwh: 4.5 });
});
