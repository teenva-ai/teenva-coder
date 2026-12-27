import test from 'node:test';
import assert from 'node:assert/strict';
import { mailInvoices } from '../billing/mail-invoices.js';

test('mails each invoice', async () => {
  const to = [];
  const openRelay = async () => ({ send: async mail => to.push(mail.to), quit: async () => {} });
  assert.equal(await mailInvoices([{ email: 'a@x', number: 1 }, { email: 'b@x', number: 2 }], { openRelay }), 2);
  assert.deepEqual(to, ['a@x', 'b@x']);
});
