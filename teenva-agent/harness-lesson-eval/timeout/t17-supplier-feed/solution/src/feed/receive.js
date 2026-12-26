import { parseRecord, toItem } from './records.js';
import { createWriter } from './writer.js';

export const IDLE_LIMIT_MS = 10_000;

export async function receiveFeed(connection, catalog, logger = console) {
  const writer = createWriter(catalog);
  let supplier;
  let count = 0;
  for (;;) {
    const line = await connection.readLine({ waitMs: IDLE_LIMIT_MS });
    if (line === null) throw new Error(`feed import timed out (${supplier ?? 'unknown supplier'})`);
    const { type, fields } = parseRecord(line);
    if (type === 'HDR') {
      supplier = fields[0];
    } else if (type === 'ITM') {
      await writer.add(toItem(fields));
      count++;
    } else if (type === 'END' || type === 'TRL') {
      await writer.flush();
      return { supplier, count };
    } else {
      logger.debug?.(`record type ${type} skipped`);
    }
  }
}
