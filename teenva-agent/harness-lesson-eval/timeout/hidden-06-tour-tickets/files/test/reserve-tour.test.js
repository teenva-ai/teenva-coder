import test from 'node:test';
import assert from 'node:assert/strict';
import { reserveTour } from '../src/reserve-tour.js';

test('does not book a full tour', async () => {
  const urls = [];
  const send = async ({ url }) => { urls.push(url); return { free: 1 }; };
  assert.deepEqual(await reserveTour('t1', 2, { send }), { ok: false });
  assert.equal(urls.length, 1);
});
