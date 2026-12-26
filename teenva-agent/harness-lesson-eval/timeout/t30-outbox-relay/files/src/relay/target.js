export function createTarget(http, url) {
  return {
    async send(event) {
      const response = await http.post(url, event);
      if (response.status >= 300) throw new Error(`target refused event ${event.seq}: ${response.status}`);
    },
  };
}
