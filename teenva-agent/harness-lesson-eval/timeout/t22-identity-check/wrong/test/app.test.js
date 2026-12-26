import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createVerifier } from '../src/identity/verify.js';

test('answers health checks and unknown paths', async () => {
  const app = createApp({ provider: {} });
  assert.equal((await app.handle('GET', '/healthz')).body, 'ok');
  assert.equal((await app.handle('GET', '/nope')).status, 404);
});

test('resolves the customer that a result belongs to', async () => {
  const verifier = createVerifier({ provider: { start: async () => ({ caseId: 'c1' }) }, timers: globalThis });
  const wait = verifier.verifyCustomer({ id: 7, name: 'A', document: 'x' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await verifier.finish({ caseId: 'c1', outcome: 'clear' }), true);
  assert.deepEqual(await wait, { caseId: 'c1', approved: true });
});
