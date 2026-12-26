import { rows } from '../db/rows.js';
import { csvLine } from './csv.js';

const FETCH_SIZE = 500;

export async function exportOrders(pool, day, write) {
  let count = 0;
  await write(csvLine(['id', 'customer', 'cents']));
  for await (const order of rows(pool, `select * from orders where day = '${day}' order by id`, FETCH_SIZE)) {
    await write(csvLine([order.id, order.customer, order.cents]));
    count++;
  }
  return count;
}
