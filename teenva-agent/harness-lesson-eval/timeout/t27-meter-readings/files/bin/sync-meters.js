import { readFileSync } from 'node:fs';
import { openSession } from '../lib/session.js';

const config = JSON.parse(readFileSync(new URL('../config/gateway.json', import.meta.url), 'utf8'));

export async function syncMeters({ connect, save }) {
  const link = await connect(config.host);
  const session = await openSession(link, config);
  let count = 0;
  for await (const reading of session.readings()) {
    await save(reading);
    count++;
  }
  return count;
}
