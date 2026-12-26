export function withLimit(promise, ms, timers) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = timers.setTimeout(() => reject(new Error(`report timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, limit]).finally(() => timers.clearTimeout(timer));
}

export async function buildReport({ month }, { queue, sales, config, timers }) {
  const rows = await sales.byCustomer(month);
  const top = rows.sort((a, b) => b.total - a.total).slice(0, config.topCustomers);
  const chart = await withLimit(queue.add('chart', { rows: top, width: config.chartWidth }), config.chartLimitMs, timers);
  return { month, customers: top.length, chart };
}
