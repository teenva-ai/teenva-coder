import { warehouses, SESSION_TIMEOUT_MS } from './warehouses.js';

export async function stockReport(sku, { openSession }) {
  const entries = await Promise.all(warehouses.map(async warehouse => {
    const session = await openSession({ warehouse, timeoutMs: SESSION_TIMEOUT_MS });
    try {
      const rows = await session.query({ sku });
      return [warehouse, rows.reduce((sum, row) => sum + row.quantity, 0)];
    } finally {
      await session.close();
    }
  }));
  return Object.fromEntries(entries);
}
