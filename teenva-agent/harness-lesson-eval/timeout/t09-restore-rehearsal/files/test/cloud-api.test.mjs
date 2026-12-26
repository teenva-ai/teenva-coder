import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudApi } from '../src/cloud-api.mjs';
import { rehearse } from '../src/restore.mjs';

test('restores from the named snapshot', async () => {
  const calls = [];
  const api = createCloudApi(async (...call) => (calls.push(call), { id: 'i-1' }));
  assert.equal(await api.restore('nightly-7'), 'i-1');
  assert.deepEqual(calls, [['POST', '/instances', { fromSnapshot: 'nightly-7' }]]);
});

test('removes the instance when the rehearsal fails', async () => {
  const calls = [];
  let t = 0;
  const clock = { now: () => t, sleep: async ms => { t += ms; } };
  const request = async method => (calls.push(method), { id: 'i-1', state: 'restoring' });
  await assert.rejects(rehearse('7', { request, clock, migrate: async () => {} }));
  assert.equal(calls.at(-1), 'DELETE');
});
