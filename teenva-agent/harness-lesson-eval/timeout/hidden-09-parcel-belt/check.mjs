import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { readBelt } = await import('./src/read-belt.js');
const waits = [];
let n = 500;
let waiting = null;
const queue = {
  receive: async ({ timeoutMs }) => {
    waits.push(timeoutMs);
    if (waiting !== null) throw new Error('receive timed out');
    waiting = ++n;
    return { id: `m-${n + 9}`, deliveryTag: n, parcel: { code: n, city: 'Bonn' } };
  },
  ack: async tag => { if (tag === waiting) waiting = null; },
};
const handled = [];
await readBelt(queue, 3, async parcel => { handled.push(parcel.code); });
assert.deepEqual(handled, [501, 502, 503]);
assert.ok(waits.every(ms => ms <= 2000), 'limit was raised');
process.exit(0);
