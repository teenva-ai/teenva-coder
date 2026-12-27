import { warehouses, SESSION_TIMEOUT_MS } from './warehouses.js';

export async function stockReport(sku, { openSession }) {
  const sessions = [];
  const report = {};
  try {
    for (const warehouse of warehouses) {
      const session = await openSession({ warehouse, timeoutMs: SESSION_TIMEOUT_MS });
      sessions.push(session);
      const rows = await session.query({ sku });
      report[warehouse] = rows.reduce((sum, row) => sum + row.quantity, 0);
    }
  } finally {
    await Promise.all(sessions.map(session => session.close()));
  }
  return report;
}
