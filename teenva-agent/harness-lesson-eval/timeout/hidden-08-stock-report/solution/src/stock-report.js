import { warehouses, SESSION_TIMEOUT_MS } from './warehouses.js';

export async function stockReport(sku, { openSession }) {
  const report = {};
  for (const warehouse of warehouses) {
    const session = await openSession({ warehouse, timeoutMs: SESSION_TIMEOUT_MS });
    try {
      const rows = await session.query({ sku });
      report[warehouse] = rows.reduce((sum, row) => sum + row.quantity, 0);
    } finally {
      await session.close();
    }
  }
  return report;
}
