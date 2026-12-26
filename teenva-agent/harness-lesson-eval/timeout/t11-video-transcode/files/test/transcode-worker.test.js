import test from 'node:test';
import assert from 'node:assert/strict';
import { handleVideo } from '../src/transcode-worker.js';
import { mapSegments } from '../src/segments.js';

const clock = { now: () => 0, setInterval: () => 1, clearInterval: () => {} };

test('encodes the segments in order', async () => {
  const broker = { extend: async () => true, complete: async () => true };
  const encoder = { encode: async segment => `${segment}.mp4` };
  assert.deepEqual(await handleVideo({ id: 'v1', segments: ['a', 'b'] }, { broker, encoder, clock }), ['a.mp4', 'b.mp4']);
});

test('runs lanes in parallel', async () => {
  let active = 0, most = 0;
  await mapSegments([1, 2, 3, 4], 2, async () => {
    most = Math.max(most, ++active);
    await new Promise(r => setImmediate(r));
    active--;
  });
  assert.equal(most, 2);
});
