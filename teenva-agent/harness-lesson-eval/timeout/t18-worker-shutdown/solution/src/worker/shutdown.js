export const DRAIN_LIMIT_MS = 25_000;

export async function shutdown(pool, { clock, connections = [] }) {
  const started = clock.now();
  pool.pause();
  pool.stop();
  while (pool.activeNames().length > 0) {
    if (clock.now() - started >= DRAIN_LIMIT_MS) {
      throw new Error('worker shutdown timed out');
    }
    await clock.sleep(1000);
  }
  for (const connection of connections) {
    await connection.close();
  }
}
