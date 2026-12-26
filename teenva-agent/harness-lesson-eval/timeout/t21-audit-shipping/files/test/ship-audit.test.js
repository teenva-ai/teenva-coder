import test from 'node:test';
import assert from 'node:assert/strict';
import { shipAudit } from '../src/ship-audit.js';
import { redact } from '../src/redact.js';

test('ships events in batches', async () => {
  let n = 0;
  const archive = { store: async () => `receipt-${++n}` };
  const events = Array.from({ length: 200 }, (_, id) => ({ id }));
  assert.deepEqual(await shipAudit(events, { archive }), { events: 200, batches: 2 });
});

test('hides private fields', () => {
  assert.deepEqual(redact({ user: 'a', token: 'x' }), { user: 'a', token: '***' });
});
