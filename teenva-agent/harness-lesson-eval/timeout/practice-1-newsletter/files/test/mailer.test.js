import test from 'node:test';
import assert from 'node:assert/strict';
import { sendInBatches } from '../src/mailer.js';

test('sends to every address', async () => {
  const mails = [];
  const result = await sendInBatches({ id: 'c1', subject: 's', body: 'b' }, ['a', 'b', 'c'], { send: async m => mails.push(m.to) }, 2);
  assert.deepEqual(result, { campaign: 'c1', sent: 3 });
  assert.deepEqual(mails, [['a', 'b'], ['c']]);
});
