import { createRpc } from '../lib/rpc.js';
import { toCents } from '../lib/money.js';

export function createQuotes(bus, options) {
  const rpc = createRpc(bus, options);
  return {
    async quote(sku, quantity) {
      const reply = await rpc.call('pricing.requests', { sku, quantity });
      return { sku, quantity, cents: toCents(reply.total) };
    },
  };
}
