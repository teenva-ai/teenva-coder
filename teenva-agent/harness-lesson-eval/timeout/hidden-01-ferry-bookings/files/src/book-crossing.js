import { readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync(new URL('../config/broker.json', import.meta.url), 'utf8'));

export async function bookCrossing(crossing, passengers, { broker }) {
  const seats = [];
  for (const passenger of passengers) {
    try {
      const reply = await broker.request({ queue: config.queue, body: { crossing, passenger }, timeoutMs: config.replyTimeoutMs });
      seats.push({ passenger, seat: reply.seat });
    } catch (cause) {
      throw new Error(`booking for ${crossing} timed out`, { cause });
    }
  }
  return seats;
}
