import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { waitFor } from '../src/wait-for.js';
import { createStorage } from '../src/storage.js';

test('resolves with the matching event only', async () => {
  const bus = new EventEmitter();
  const wait = waitFor(bus, 'ping', e => e.id === 2, 100, globalThis);
  bus.emit('ping', { id: 1 });
  bus.emit('ping', { id: 2 });
  assert.deepEqual(await wait, { id: 2 });
  assert.equal(bus.listenerCount('ping'), 0);
});

test('rejects when nothing matches in time', async () => {
  await assert.rejects(waitFor(new EventEmitter(), 'ping', () => true, 10, globalThis), /timed out/);
});

test('storage clears its reservation', async () => {
  const storage = createStorage({ copyFrom: async () => {} });
  await storage.reserve('a');
  assert.deepEqual(await storage.put('a', 'u'), { key: 'a', reserved: 0 });
});
