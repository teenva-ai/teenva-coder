export async function* rows(pool, sql, fetchSize) {
  const client = await pool.acquire();
  const cursor = await client.query(sql);
  let batch = await cursor.read(fetchSize);
  while (batch.length) {
    yield* batch;
    batch = await cursor.read(fetchSize);
  }
  pool.release(client);
}
