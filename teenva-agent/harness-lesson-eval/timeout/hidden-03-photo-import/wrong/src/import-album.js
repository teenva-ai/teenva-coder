import { readFileSync } from 'node:fs';

const options = JSON.parse(readFileSync(new URL('../import.json', import.meta.url), 'utf8'));

export async function importAlbum(albumId, { api, store }) {
  let cursor = 0;
  let count = 0;
  while (cursor !== null) {
    const page = await api.list({ albumId, cursor, limit: options.pageSize, timeoutMs: options.requestTimeoutMs });
    await Promise.all(page.items.map(photo => store.save(photo)));
    count += page.items.length;
    cursor = page.next;
  }
  return count;
}
