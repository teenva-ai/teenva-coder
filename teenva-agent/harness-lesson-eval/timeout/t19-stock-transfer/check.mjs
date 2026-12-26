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
const { createTransfers } = await import('./src/transfers.js');
const clock = virtualClock();
const levels = { oslo: 50, bergen: 50, malmo: 50 };
const stock = {
  read: async site => { await clock.sleep(5); return levels[site]; },
  write: async (site, sku, v) => { await clock.sleep(5); levels[site] = v; },
};
const entries = [];
const transfers = createTransfers({ stock, clock, ledgerApi: { append: async e => { await clock.sleep(100); entries.push(e); } } });
const plan = [['oslo', 'bergen', 1], ['bergen', 'oslo', 2], ['malmo', 'oslo', 3], ['oslo', 'malmo', 4], ['bergen', 'malmo', 5], ['malmo', 'bergen', 6]];
await clock.run(Promise.all(plan.map(([from, to, quantity]) => transfers.move({ from, to, quantity, sku: 'K' }))));
assert.deepEqual(levels, { oslo: 50 - 1 + 2 + 3 - 4, bergen: 50 + 1 - 2 - 5 + 6, malmo: 50 - 3 + 4 + 5 - 6 });
assert.equal(entries.length, 6);
assert.ok(clock.now() < 5000);
const cfg = JSON.parse((await import('node:fs')).readFileSync('config/warehouse.json', 'utf8'));
assert.ok(!(cfg.lockWaitMs > 5000), 'limit was raised');
process.exit(0);
