import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { translateText } = await import('./src/translate.js');
let t = 0, calls = 0;
const clock = { now: () => t, sleep: async ms => { t += ms; } };
const http = {
  post: async () => { t += 500; return { status: 202, body: { id: 'req_1', job: { id: 'job_9', status: 'queued' } } }; },
  get: async url => {
    if (++calls > 20000) process.exit(1);
    t += 60;
    if (!url.endsWith('/v2/jobs/job_9')) return { status: 404, body: { error: 'no such job' } };
    return { status: 200, body: t < 6000 ? { id: 'job_9', status: 'running' } : { id: 'job_9', status: 'succeeded', output: { text: 'hej' } } };
  },
};
assert.equal(await translateText('hi', 'sv', { http, clock }), 'hej');
assert.ok(t <= 120000);
t = 0;
await assert.rejects(translateText('hi', 'sv', { clock, http: { post: http.post, get: async () => { t += 60; if (++calls > 20000) process.exit(1); return { status: 200, body: { status: 'running' } }; } } }));
assert.ok(t <= 125000, 'limit was raised');
process.exit(0);
