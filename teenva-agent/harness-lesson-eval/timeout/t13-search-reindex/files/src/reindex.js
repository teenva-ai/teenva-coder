import { readEnv } from './env.js';

const env = readEnv('search');

export async function reindex(products, { cluster, clock }) {
  const started = clock.now();
  const index = env.SEARCH_INDEX;
  const rows = Number(env.BULK_ROWS);
  for (let at = 0; at < products.length; at += rows) {
    await cluster.bulk(index, products.slice(at, at + rows));
  }

  const refresh = await cluster.refresh(index);
  const confirmed = new Set();
  while (confirmed.size < Number(env.SEARCH_SHARDS)) {
    if (clock.now() - started >= Number(env.REINDEX_LIMIT_MS)) {
      throw new Error(`reindex of ${index} timed out`);
    }
    await clock.sleep(Number(env.ACK_POLL_MS));
    for (const shard of await cluster.confirmations(refresh)) confirmed.add(shard);
  }
  return { products: products.length, shards: confirmed.size };
}
