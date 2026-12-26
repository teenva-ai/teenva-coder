import { rows } from '../db/rows.js';

export async function previewOrders(pool, day, limit = 20) {
  const found = [];
  for await (const order of rows(pool, `select * from orders where day = '${day}' order by id`, 50)) {
    found.push(order);
    if (found.length === limit) break;
  }
  return found;
}
