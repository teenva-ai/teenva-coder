import test from 'node:test';
import assert from 'node:assert/strict';
import { syncContacts } from '../src/sync-contacts.js';
import { memoryStore } from '../src/store.js';

test('stores the contacts of a small account', async () => {
  const store = memoryStore();
  const get = async () => ({ contacts: [{ id: 1, email: ' A@x.org ' }, { id: 2 }] });
  assert.equal(await syncContacts('acme', { get, store }), 2);
  assert.equal(store.rows.get('acme/1').email, 'a@x.org');
});

test('keeps reading while there are more pages', async () => {
  const pages = [{ contacts: [{ id: 1 }], next: 'p2' }, { contacts: [{ id: 2 }] }];
  assert.equal(await syncContacts('acme', { get: async () => pages.shift(), store: memoryStore() }), 2);
});
