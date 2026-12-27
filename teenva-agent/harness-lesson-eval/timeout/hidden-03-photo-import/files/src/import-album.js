import { readFileSync } from 'node:fs';

const options = JSON.parse(readFileSync(new URL('../import.json', import.meta.url), 'utf8'));

export async function importAlbum(albumId, { api, store }) {
  let cursor = 0;
  let count = 0;
  while (cursor !== null) {
    const page = await api.list({ albumId, cursor, limit: options.pageSize, timeoutMs: options.requestTimeoutMs });
    for (const photo of page.items) {
      await store.save(photo);
      count++;
    }
    cursor = page.next;
  }
  return count;
}
