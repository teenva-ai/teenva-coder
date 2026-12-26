export function createPool({ clock }) {
  const active = new Map();
  let accepting = true;
  let stopped = false;
  let nextId = 1;

  async function track(name, work) {
    const id = nextId++;
    active.set(id, name);
    try {
      return await work();
    } finally {
      active.delete(id);
    }
  }

  return {
    submit(name, work) {
      if (!accepting) throw new Error(`worker is closing, ${name} refused`);
      return track(name, work);
    },
    every(name, ms, work) {
      return track(name, async () => {
        while (!stopped) {
          await work();
          await clock.sleep(ms);
        }
      });
    },
    pause() {
      accepting = false;
    },
    stop() {
      stopped = true;
    },
    activeNames: () => [...active.values()],
  };
}
