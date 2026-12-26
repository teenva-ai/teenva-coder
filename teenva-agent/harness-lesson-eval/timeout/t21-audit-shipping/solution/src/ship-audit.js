import { readFileSync } from 'node:fs';
import { createBatcher } from './batcher.js';
import { redact } from './redact.js';

const config = JSON.parse(readFileSync(new URL('../config/audit.json', import.meta.url), 'utf8'));

export async function shipAudit(events, { archive, timers = globalThis }) {
  const batcher = createBatcher({ size: config.batchSize, send: batch => archive.store(config.archive, batch) });
  let timer;
  const limit = new Promise((_, reject) => {
    timer = timers.setTimeout(() => reject(new Error('audit shipping timed out')), config.limitMs);
  });
  const work = async () => {
    const pending = Promise.all(events.map(event => batcher.add(redact(event))));
    await batcher.close();
    const receipts = await pending;
    return { events: receipts.length, batches: new Set(receipts).size };
  };
  return Promise.race([work(), limit]).finally(() => timers.clearTimeout(timer));
}
