export function createCrmClient({ get, baseUrl, pageSize }) {
  return {
    async contactsPage(account, next) {
      const query = new URLSearchParams({ page_size: String(pageSize) });
      if (next) query.set('page_token', next);
      const body = await get(`${baseUrl}/accounts/${account}/contacts?${query}`);
      return { contacts: body.contacts, next: body.next ?? null };
    },
  };
}
