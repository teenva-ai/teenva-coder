import { RECEIVE_TIMEOUT_MS } from './settings.js';

export async function readBelt(queue, count, handle) {
  const done = [];
  while (done.length < count) {
    const message = await queue.receive({ timeoutMs: RECEIVE_TIMEOUT_MS });
    await queue.ack(message.id);
    await handle(message.parcel);
    done.push(message.parcel);
  }
  return done;
}
