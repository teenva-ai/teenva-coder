import { readFileSync } from 'node:fs';
import { createLocks } from './lock.js';
import { marketOf } from './regions.js';

const config = JSON.parse(readFileSync(new URL('../config/publish.json', import.meta.url), 'utf8'));

export async function publishCatalog({ region, items }, { store, cdn, clock }) {
  const locks = createLocks({ store, clock, waitMs: config.lockWaitMs, ttlMs: config.lockTtlMs, retryEveryMs: config.retryEveryMs });
  region = marketOf(region);
  await locks.acquire(region.id);
  try {
    const visible = items.filter(item => !item.hiddenIn?.includes(region.country));
    await cdn.upload(`${region.id}/catalog.json`, visible);
    for (let at = 0; at < visible.length; at += config.cdnPurgeBatch) {
      await cdn.purge(visible.slice(at, at + config.cdnPurgeBatch).map(item => `/${region.id}/${item.sku}`));
    }
    return { region: region.id, published: visible.length };
  } finally {
    await locks.release(region.id);
  }
}
