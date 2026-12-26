import { randomUUID } from 'node:crypto';

export const CALL_LIMIT_MS = 8000;

export function createRpc(bus, { timers = globalThis } = {}) {
  const pending = new Map();

  bus.subscribe('pricing.replies', message => {
    const correlation = message.correlation.toLowerCase();
    const call = pending.get(correlation);
    if (!call) return;
    pending.delete(correlation);
    timers.clearTimeout(call.timer);
    call.resolve(message.body);
  });

  return {
    async call(topic, body) {
      const correlation = randomUUID();
      await bus.publish(topic, { correlation, replyTo: 'pricing.replies', body });
      return new Promise((resolve, reject) => {
        const timer = timers.setTimeout(() => {
          pending.delete(correlation);
          reject(new Error(`${topic} timed out after ${CALL_LIMIT_MS}ms`));
        }, CALL_LIMIT_MS);
        pending.set(correlation, { resolve, timer });
      });
    },
  };
}
