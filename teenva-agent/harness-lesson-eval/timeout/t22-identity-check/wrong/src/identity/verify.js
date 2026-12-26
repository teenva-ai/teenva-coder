export const VERIFY_LIMIT_MS = 30_000;

export function createVerifier({ provider, timers }) {
  const open = new Map();
  return {
    async verifyCustomer(customer) {
      const { caseId } = await provider.start({ name: customer.name, document: customer.document });
      return new Promise((resolve, reject) => {
        const timer = timers.setTimeout(() => {
          open.delete(caseId);
          reject(new Error(`identity check for ${customer.id} timed out`));
        }, VERIFY_LIMIT_MS);
        open.set(caseId, { resolve, timer });
      });
    },
    async finish({ caseId, outcome }) {
      let entry = open.get(caseId);
      for (let tries = 0; !entry && tries < 20; tries++) {
        await new Promise(resolve => timers.setTimeout(resolve, 100));
        entry = open.get(caseId);
      }
      if (!entry) return false;
      open.delete(caseId);
      timers.clearTimeout(entry.timer);
      entry.resolve({ caseId, approved: outcome === 'clear' });
      return true;
    },
  };
}
