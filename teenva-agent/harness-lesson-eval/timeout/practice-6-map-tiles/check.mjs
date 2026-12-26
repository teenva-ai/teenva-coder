import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
const { buildTiles } = await import('./src/build-tiles.js');
let t = 0, n = 0, busyUntil = -1, early = 0;
const clock = { now: () => t, sleep: async ms => { t += ms; } };
const http = { get: async path => {
  t += 5;
  if (t < busyUntil) { early++; return { status: 503, headers: { 'x-cooldown': String(busyUntil - t) } }; }
  if (++n % 5 === 0) { busyUntil = t + 750; return { status: 503, headers: { 'x-cooldown': '750' } }; }
  return { status: 200, body: path, headers: {} };
} };
const tiles = await buildTiles(3, { http, clock });
assert.equal(tiles.size, 64);
assert.equal(early, 0, 'came back too early');
assert.ok(t <= 60000);
process.exit(0);
