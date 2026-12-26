import test from 'node:test';
import assert from 'node:assert/strict';
import { publishCatalog } from '../src/publish.js';

function setup() {
  const keys = new Map();
  let t = 0;
  return {
    keys,
    store: { setIfAbsent: async (k, v) => (keys.has(k) ? false : (keys.set(k, v), true)), remove: async k => keys.delete(k) },
    clock: { now: () => t, sleep: async ms => { t += ms; } },
    cdn: { uploads: [], async upload(path, items) { this.uploads.push([path, items.length]); }, async purge() {} },
  };
}

test('publishes visible items', async () => {
  const deps = setup();
  const items = [{ sku: 'a' }, { sku: 'b', hiddenIn: ['FR'] }];
  assert.deepEqual(await publishCatalog({ region: 'eu-west', items }, deps), { region: 'eu-west', published: 1 });
  assert.deepEqual(deps.cdn.uploads, [['eu-west/catalog.json', 1]]);
});

test('waits for another publisher, then gives up', async () => {
  const deps = setup();
  deps.keys.set('lock:catalog:us-east', 1);
  await assert.rejects(publishCatalog({ region: 'us-east', items: [] }, deps), /timed out/);
});
