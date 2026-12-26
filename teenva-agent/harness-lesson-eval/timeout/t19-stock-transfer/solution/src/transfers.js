import { readFileSync } from 'node:fs';
import { createSiteLocks } from './site-locks.js';
import { createLedger } from './ledger.js';

const config = JSON.parse(readFileSync(new URL('../config/warehouse.json', import.meta.url), 'utf8'));

export function createTransfers({ stock, ledgerApi, clock }) {
  const locks = createSiteLocks({ clock, waitMs: config.lockWaitMs, pollMs: config.lockPollMs });
  const ledger = createLedger(ledgerApi, config.ledgerRetries);

  async function move({ from, to, sku, quantity }) {
    const [first, second] = [from, to].sort();
    const freeFirst = await locks.take(first);
    let freeSecond;
    try {
      freeSecond = await locks.take(second);
      const available = await stock.read(from, sku);
      if (available < quantity) throw new Error(`${from} has only ${available} of ${sku}`);
      await stock.write(from, sku, available - quantity);
      await stock.write(to, sku, (await stock.read(to, sku)) + quantity);
      await ledger.record({ from, to, sku, quantity });
    } finally {
      freeSecond?.();
      freeFirst();
    }
  }

  return { move };
}
