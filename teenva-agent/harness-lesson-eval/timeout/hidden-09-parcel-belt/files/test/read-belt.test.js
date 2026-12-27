import test from 'node:test';
import assert from 'node:assert/strict';
import { readBelt } from '../src/read-belt.js';
import { label } from '../src/label.js';

test('handles parcels in order', async () => {
  let n = 0;
  const labels = [];
  const queue = { receive: async () => ({ id: `m${++n}`, deliveryTag: n, parcel: { code: n, city: 'Bonn' } }), ack: async () => {} };
  await readBelt(queue, 2, async parcel => labels.push(label(parcel)));
  assert.deepEqual(labels, ['1 BONN', '2 BONN']);
});
