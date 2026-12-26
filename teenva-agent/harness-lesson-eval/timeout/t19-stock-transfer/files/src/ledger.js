export function createLedger(api, retries) {
  return {
    async record(entry) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await api.append(entry);
        } catch (error) {
          if (attempt >= retries) throw error;
        }
      }
    },
  };
}
