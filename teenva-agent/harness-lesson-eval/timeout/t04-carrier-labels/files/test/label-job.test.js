import test from 'node:test';
import assert from 'node:assert/strict';
import { createLabel, LabelTimeout } from '../src/label-job.js';
import { backoffMs } from '../src/backoff.js';

function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async ms => { t += ms; } };
}
const shipment = { carrier: 'parcelway', reference: 'S-1', weight: 2 };

test('retries after a server error', async () => {
  const answers = [{ status: 503 }, { status: 201, body: { tracking: 'PW1' } }];
  assert.deepEqual(await createLabel(shipment, { send: async () => answers.shift(), clock: fakeClock() }), { tracking: 'PW1', attempts: 2 });
});

test('gives up on a carrier that stays down', async () => {
  await assert.rejects(createLabel(shipment, { send: async () => ({ status: 503 }), clock: fakeClock() }), LabelTimeout);
});

test('backoff grows', () => {
  assert.ok(backoffMs(3, 100) > backoffMs(2, 100));
});
