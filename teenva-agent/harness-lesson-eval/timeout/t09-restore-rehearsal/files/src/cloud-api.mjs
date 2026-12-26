export function createCloudApi(request) {
  return {
    async restore(snapshot) {
      const body = await request('POST', '/instances', { fromSnapshot: snapshot });
      return body.id;
    },
    async describe(id) {
      const body = await request('GET', `/instances/${id}`);
      return { id, state: body.state, endpoint: body.endpoint };
    },
    async remove(id) {
      await request('DELETE', `/instances/${id}`);
    },
  };
}
