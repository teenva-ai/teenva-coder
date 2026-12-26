export function memoryStore() {
  const rows = new Map();
  return {
    rows,
    async upsert(account, contact) {
      rows.set(`${account}/${contact.id}`, { ...contact, email: contact.email?.trim().toLowerCase() ?? null });
    },
  };
}
