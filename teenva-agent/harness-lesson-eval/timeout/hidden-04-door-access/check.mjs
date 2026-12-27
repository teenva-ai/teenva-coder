import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
new Worker("setTimeout(() => process.kill(process.pid, 'SIGKILL'), 4500)", { eval: true }).unref();
import { EventEmitter } from 'node:events';
const { openDoor } = await import('./src/open-door.js');
const seen = [];
const timers = { setTimeout: (f, ms) => { seen.push(ms); return setTimeout(f, ms / 20); }, clearTimeout };
const door = (...states) => {
  const c = new EventEmitter();
  c.send = async () => { states.forEach((state, i) => setTimeout(() => c.emit('state', { doorId: 'side-1', state }), 20 + 20 * i)); };
  return c;
};
await openDoor(door('released'), 'side-1', { timers });
await openDoor(door('open'), 'side-1', { timers });
await assert.rejects(openDoor(door('secured'), 'side-1', { timers }), /timed out/);
assert.ok(seen.every(ms => ms <= 6000), 'limit was raised');
process.exit(0);
