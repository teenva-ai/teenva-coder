const BATCH = 25;

export function createWriter(catalog) {
  let batch = [];
  async function flush() {
    await Promise.all(batch.map(item => catalog.save(item)));
    batch = [];
  }
  return {
    flush,
    async add(item) {
      batch.push(item);
      if (batch.length >= BATCH) await flush();
    },
  };
}
