export function createStorage(bucket) {
  const reserved = new Set();
  return {
    async reserve(key) {
      reserved.add(key);
    },
    async put(key, url) {
      await bucket.copyFrom(url, key);
      reserved.delete(key);
      return { key, reserved: reserved.size };
    },
  };
}
