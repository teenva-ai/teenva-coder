import test from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/worker/pool.js';
import { shutdown } from '../src/worker/shutdown.js';

const clock = { now: () => 0, sleep: () => new Promise(resolve => setImmediate(resolve)) };

test('refuses new jobs while closing', async () => {
  const pool = createPool({ clock });
  pool.pause();
  assert.throws(() => pool.submit('mail', async () => {}), /closing/);
});

test('waits for a running job', async () => {
  const pool = createPool({ clock });
  let done = false;
  pool.submit('mail', async () => { await clock.sleep(); await clock.sleep(); done = true; });
  await shutdown(pool, { clock });
  assert.equal(done, true);
});
