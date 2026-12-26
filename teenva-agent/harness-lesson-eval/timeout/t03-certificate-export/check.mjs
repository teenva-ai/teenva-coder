import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
import { EventEmitter } from 'node:events';
const { exportCertificate } = await import('./src/export-job.js');
const events = new EventEmitter();
const seen = [];
const timers = { setTimeout: (f, ms) => { seen.push(ms); return setTimeout(f, ms / 100); }, clearTimeout };
const renderer = {
  events,
  start: async () => {
    setTimeout(() => events.emit('export.completed', { type: 'export.completed', jobId: 'other', url: 'u0' }), 20);
    setTimeout(() => events.emit('export.completed', { type: 'export.completed', jobId: 'rx-1', url: 'u1' }), 40);
    return { jobId: 'rx-1' };
  },
};
const copied = [];
await exportCertificate({ id: 'cert-1' }, { renderer, timers, storage: { reserve: async () => {}, put: async (k, url) => copied.push(url) } });
assert.deepEqual(copied, ['u1']);
assert.ok(seen.every(ms => ms <= 15000), 'limit was raised');
process.exit(0);
