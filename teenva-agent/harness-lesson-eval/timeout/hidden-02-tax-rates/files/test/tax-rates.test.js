import test from 'node:test';
import assert from 'node:assert/strict';
import { taxRates } from '../lib/tax-rates.js';

test('collects a rate per region', async () => {
  const connect = async () => ({ get: async path => path.length, close: async () => {} });
  assert.deepEqual(await taxRates(['de', 'fra'], { connect }), { de: 9, fra: 10 });
});
