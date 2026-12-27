import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { mailInvoices } = await import('./billing/mail-invoices.js');
const waits = [];
const to = [];
const openRelay = async ({ port, secure, timeoutMs }) => {
  waits.push(timeoutMs);
  if (port !== 2525 || secure !== true) throw new Error('greeting timed out');
  return { send: async mail => { to.push(mail.to); }, quit: async () => {} };
};
assert.equal(await mailInvoices([{ email: 'a@x', number: 1 }, { email: 'b@x', number: 2 }], { openRelay }), 2);
assert.deepEqual(to, ['a@x', 'b@x']);
assert.ok(waits.every(ms => ms <= 8000), 'limit was raised');
process.exit(0);
