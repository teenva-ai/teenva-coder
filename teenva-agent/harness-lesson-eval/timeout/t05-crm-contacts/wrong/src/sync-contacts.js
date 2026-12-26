import { readFileSync } from 'node:fs';
import { createCrmClient } from './crm-client.js';

const config = JSON.parse(readFileSync(new URL('../config/sync.json', import.meta.url), 'utf8'));

export async function syncContacts(account, { get, store, clock = Date }) {
  const client = createCrmClient({ get, ...config });
  const started = clock.now();
  let next = null;
  let written = 0;
  do {
    const page = await client.contactsPage(account, next);
    await Promise.all(page.contacts.map(contact => store.upsert(account, contact)));
    written += page.contacts.length;
    if (clock.now() - started > config.limitMs) {
      throw new Error(`contact sync for ${account} timed out after ${config.limitMs}ms`);
    }
    next = page.next;
  } while (next);
  return written;
}
