export function createTranslateApi(http, baseUrl) {
  return {
    async submit(text, target) {
      const response = await http.post(`${baseUrl}/translations`, { text, target });
      if (response.status !== 202) throw new Error(`translation refused: ${response.status}`);
      return response.body.job.id;
    },
    async lookup(id) {
      const response = await http.get(`${baseUrl}/jobs/${id}`);
      if (response.status === 404 || response.status === 429) return { status: 'pending' };
      if (response.status !== 200) throw new Error(`lookup of ${id} failed: ${response.status}`);
      return response.body;
    },
  };
}
