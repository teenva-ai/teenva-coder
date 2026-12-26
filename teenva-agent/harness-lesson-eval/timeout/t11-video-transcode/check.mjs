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
const { handleVideo } = await import('./src/transcode-worker.js');
const clock = virtualClock();
let until = 30000;
const hold = () => clock.now() <= until;
const broker = {
  extend: async () => { if (!hold()) return false; until = clock.now() + 30000; return true; },
  complete: async () => hold(),
};
const encoder = { encode: async s => { await clock.sleep(48000); return `${s}.mp4`; } };
const parts = await clock.run(handleVideo({ id: 'vid-1', segments: ['a', 'b'] }, { broker, encoder, clock }));
assert.deepEqual(parts, ['a.mp4', 'b.mp4']);
const slow = { encode: async () => { await clock.sleep(140000); return 'x'; } };
until = clock.now() + 30000;
await assert.rejects(clock.run(handleVideo({ id: 'vid-2', segments: ['a'] }, { broker, encoder: slow, clock })), 'limit was raised');
process.exit(0);
