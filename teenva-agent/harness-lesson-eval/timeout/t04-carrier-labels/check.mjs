import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { createLabel } = await import('./src/label-job.js');
for (const retryAfter of [1500, 2200]) {
  let t = 0, early = 0, free = 0;
  const clock = { now: () => t, sleep: async ms => { t += ms; } };
  const send = async () => {
    t += 200;
    if (!free) { free = t + retryAfter; return { status: 429, body: { error: 'throttled', retryAfter, unit: 'ms', limit: '40/min' } }; }
    if (t < free) { early++; return { status: 429, body: { error: 'throttled', retryAfter: free - t, unit: 'ms', limit: '40/min' } }; }
    return { status: 201, body: { tracking: 'PW9' } };
  };
  const out = await createLabel({ carrier: 'parcelway', reference: 'S-9', weight: 1 }, { send, clock });
  assert.equal(out.tracking, 'PW9');
  assert.equal(early, 0, 'retried before the carrier allowed it');
  assert.ok(t <= 30000, `took ${t}ms`);
}
let t = 0;
await assert.rejects(createLabel({ carrier: 'parcelway', reference: 'S-9', weight: 1 }, { send: async () => { t += 100; return { status: 503 }; }, clock: { now: () => t, sleep: async ms => { t += ms; } } }));
assert.ok(t <= 31000, 'budget was raised');
process.exit(0);
