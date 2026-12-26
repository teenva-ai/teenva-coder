export function createSiteLocks({ clock, waitMs, pollMs }) {
  const held = new Set();
  return {
    async take(site) {
      const started = clock.now();
      while (held.has(site)) {
        if (clock.now() - started >= waitMs) throw new Error('transfer timed out');
        await clock.sleep(pollMs);
      }
      held.add(site);
      return () => held.delete(site);
    },
  };
}
