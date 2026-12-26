export function createPool({ open, size = 20, waitMs = 10_000, clock }) {
  const idle = [];
  let total = 0;
  return {
    async acquire() {
      const started = clock.now();
      while (!idle.length && total >= size) {
        if (clock.now() - started >= waitMs) throw new Error('order export timed out');
        await clock.sleep(100);
      }
      if (idle.length) return idle.pop();
      total++;
      return open();
    },
    release(client) {
      idle.push(client);
    },
    stats: () => ({ total, idle: idle.length }),
  };
}
