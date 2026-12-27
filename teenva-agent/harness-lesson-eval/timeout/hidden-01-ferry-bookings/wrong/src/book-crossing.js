import { readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync(new URL('../config/broker.json', import.meta.url), 'utf8'));

export async function bookCrossing(crossing, passengers, { broker }) {
  return Promise.all(passengers.map(async passenger => {
    try {
      const reply = await broker.request({ queue: config.queue, body: { crossing, passenger }, timeoutMs: config.replyTimeoutMs });
      return { passenger, seat: reply.seat };
    } catch (cause) {
      throw new Error(`booking for ${crossing} timed out`, { cause });
    }
  }));
}
