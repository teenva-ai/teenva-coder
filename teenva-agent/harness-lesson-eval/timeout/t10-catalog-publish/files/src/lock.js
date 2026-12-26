export function createLocks({ store, clock, waitMs, ttlMs, retryEveryMs }) {
  const key = name => `lock:catalog:${name}`;
  return {
    async acquire(name) {
      const started = clock.now();
      while (!(await store.setIfAbsent(key(name), 1, ttlMs))) {
        if (clock.now() - started >= waitMs) {
          throw new Error(`publish timed out after ${waitMs}ms`);
        }
        await clock.sleep(retryEveryMs);
      }
    },
    async release(name) {
      await store.remove(key(name));
    },
  };
}
