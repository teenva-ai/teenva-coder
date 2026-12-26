import { readFileSync } from 'node:fs';
import { createSiteLocks } from './site-locks.js';
import { createLedger } from './ledger.js';

const config = JSON.parse(readFileSync(new URL('../config/warehouse.json', import.meta.url), 'utf8'));

export function createTransfers({ stock, ledgerApi, clock }) {
  const locks = createSiteLocks({ clock, waitMs: config.lockWaitMs, pollMs: config.lockPollMs });
  const ledger = createLedger(ledgerApi, config.ledgerRetries);

  async function move({ from, to, sku, quantity }) {
    const freeSource = await locks.take(from);
    try {
      const available = await stock.read(from, sku);
      if (available < quantity) throw new Error(`${from} has only ${available} of ${sku}`);
      const freeTarget = await locks.take(to);
      try {
        await stock.write(from, sku, available - quantity);
        await stock.write(to, sku, (await stock.read(to, sku)) + quantity);
        await ledger.record({ from, to, sku, quantity });
      } finally {
        freeTarget();
      }
    } finally {
      freeSource();
    }
  }

  return { move };
}
