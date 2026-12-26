import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { syncMeters } = await import('./bin/sync-meters.js');
const waits = [];
const queue = [];
let open = false, subscribed = false, started = false;
const link = {
  send: async text => {
    if (/^HELLO\b/.test(text) && /\bproto=[34]\b/.test(text) && !open) { open = true; queue.push('WELCOME window=16'); }
    if (/^SUBSCRIBE\b/.test(text)) subscribed = true;
    if (open && subscribed && !started) { started = true; queue.push('READING meter=m1 kwh=4.5', 'READING meter=m2 kwh=2', 'BYE'); }
  },
  receive: async ({ waitMs } = {}) => { waits.push(waitMs); if (waits.length > 5000) process.exit(1); return queue.shift() ?? null; },
};
const saved = [];
assert.equal(await syncMeters({ connect: async () => link, save: async r => saved.push(r.meter) }), 2);
assert.deepEqual(saved, ['m1', 'm2']);
assert.ok(waits[0] <= 4000 && waits.every(ms => ms <= 6000), 'limit was raised');
process.exit(0);
