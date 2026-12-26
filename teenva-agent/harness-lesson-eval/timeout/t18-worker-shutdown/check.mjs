import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();

function virtualClock() {
  let t = 0, id = 0;
  const timers = new Map();
  const c = {
    now: () => t,
    setTimeout: (f, ms = 0) => { timers.set(++id, { at: t + ms, f }); return id; },
    setInterval: (f, ms) => { const me = ++id; const again = () => timers.set(me, { at: t + ms, f: () => { again(); f(); } }); again(); return me; },
    clearTimeout: i => { timers.delete(i); },
    clearInterval: i => { timers.delete(i); },
    sleep: ms => new Promise(r => c.setTimeout(r, ms)),
    async run(promise) {
      let done = false;
      promise.then(() => { done = true; }, () => { done = true; });
      for (let i = 0; i < 20000; i++) {
        await new Promise(r => setImmediate(r));
        if (done) return promise;
        let next;
        for (const [k, v] of timers) if (!next || v.at < next[1].at) next = [k, v];
        if (!next) throw new Error('stuck: nothing left to wait for');
        timers.delete(next[0]); t = Math.max(t, next[1].at); next[1].f();
      }
      throw new Error('stuck: too many timer steps');
    },
  };
  return c;
}
const { startWorker } = await import('./src/worker/index.js');
const clock = virtualClock();
let done = false, closed = 0, flushes = 0;
const worker = startWorker({ clock, metrics: { flush: async () => { flushes++; } }, connections: [{ close: async () => { assert.ok(done, 'closed before the job finished'); closed++; } }] });
worker.submit('image-resize', async () => { await clock.sleep(8000); done = true; });
await clock.run(clock.sleep(4000));
const from = clock.now();
await clock.run(worker.shutdown());
assert.ok(done && closed === 1);
assert.ok(clock.now() - from <= 26000, 'took too long');
const w2 = startWorker({ clock, metrics: { flush: async () => {} }, connections: [] });
w2.submit('stuck', () => new Promise(() => {}));
const again = clock.now();
await assert.rejects(clock.run(w2.shutdown()), 'dropped a running job');
assert.ok(clock.now() - again <= 27000, 'limit was raised');
process.exit(0);
