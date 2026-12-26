import test from 'node:test';
import assert from 'node:assert/strict';
import { relayOutbox } from '../src/relay/relay.js';

function setup(...reads) {
  let t = 0;
  const sent = [];
  return {
    sent,
    clock: { now: () => t, sleep: async ms => { t += ms; } },
    outbox: { read: async () => reads.shift() ?? [] },
    target: { send: async event => sent.push(event.seq) },
  };
}
const event = seq => ({ seq, kind: 'event', body: {} });

test('restores the order of events', async () => {
  const deps = setup([event(2), event(1)], [event(4)], [event(3)]);
  await relayOutbox({ from: 1, to: 4 }, deps);
  assert.deepEqual(deps.sent, [1, 2, 3, 4]);
});

test('stops when an event is missing', async () => {
  const deps = setup([event(1), event(3)]);
  await assert.rejects(relayOutbox({ from: 1, to: 3 }, deps), /timed out/);
  assert.deepEqual(deps.sent, [1]);
});
