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
    finish({ caseId, outcome }) {
      const entry = open.get(caseId);
      if (!entry) return false;
      open.delete(caseId);
      timers.clearTimeout(entry.timer);
      entry.resolve({ caseId, approved: outcome === 'clear' });
      return true;
    },
  };
}
