import { readFileSync } from 'node:fs';
import { delayFor } from './backoff.js';

const carriers = JSON.parse(readFileSync(new URL('../config/carriers.json', import.meta.url), 'utf8'));

export class LabelTimeout extends Error {}

export async function createLabel(shipment, { send, clock }) {
  const carrier = carriers[shipment.carrier];
  const deadline = clock.now() + carrier.budgetMs;

  for (let attempt = 1; attempt <= carrier.maxAttempts; attempt++) {
    const response = await send(`${carrier.baseUrl}/labels`, { reference: shipment.reference, weight: shipment.weight });
    if (response.status === 201) {
      return { tracking: response.body.tracking, attempts: attempt };
    }
    if (response.status < 500 && response.status !== 429) {
      throw new Error(`carrier rejected ${shipment.reference}: ${response.status}`);
    }
    const delay = delayFor(response, attempt, carrier.baseDelayMs);
    if (clock.now() + delay > deadline) break;
    await clock.sleep(delay);
  }
  throw new LabelTimeout(`label for ${shipment.reference} timed out`);
}
