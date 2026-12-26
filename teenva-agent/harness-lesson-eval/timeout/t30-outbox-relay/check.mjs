import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { relayOutbox } = await import('./src/relay/relay.js');
const event = seq => ({ seq, kind: 'event', body: { n: seq } });
const gone = seq => ({ seq, kind: 'void' });
async function run(range, ...reads) {
  let t = 0, n = 0;
  const sent = [];
  const deps = {
    clock: { now: () => t, sleep: async ms => { t += ms; } },
    outbox: { read: async () => { t += 10; if (++n > 20000) process.exit(1); return reads.shift() ?? []; } },
    target: { send: async e => { sent.push(e.seq); } },
  };
  let failed = false;
  try { await relayOutbox(range, deps); } catch { failed = true; }
  return { sent, failed, t };
}
let r = await run({ from: 1, to: 7 }, [event(1), event(3)], [gone(2), event(5), event(4)], [gone(6), event(7)]);
assert.deepEqual([r.failed, r.sent], [false, [1, 3, 4, 5, 7]]);
r = await run({ from: 1, to: 3 }, [event(1), event(2), gone(3)]);
assert.deepEqual([r.failed, r.sent], [false, [1, 2]]);
r = await run({ from: 1, to: 4 }, [event(1), gone(2), event(4)]);
assert.deepEqual([r.failed, r.sent], [true, [1]]);
assert.ok(r.t <= 12000, 'limit was raised');
process.exit(0);
