import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { renderNext } = await import('./src/render-worker.js');
const waits = [];
const acked = [];
const channel = {
  prefetch: async () => {},
  get: async (queue, { waitMs } = {}) => {
    waits.push(waitMs);
    return queue === 'billing.invoices.render' ? { tag: 9, body: '{"id":"inv-20931"}' } : null;
  },
  ack: async m => acked.push(m.tag),
};
const out = await renderNext({ channel, assets: { font: async f => f }, pdf: { render: async i => `${i.id}.pdf` } });
assert.equal(out.invoice, 'inv-20931');
assert.deepEqual(acked, [9]);
assert.ok(waits.every(w => w <= 5000), 'limit was raised');
process.exit(0);
