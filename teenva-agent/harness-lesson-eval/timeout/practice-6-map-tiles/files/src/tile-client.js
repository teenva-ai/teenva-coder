export function createTileClient(http) {
  return {
    async tile(z, x, y) {
      const response = await http.get(`/tiles/${z}/${x}/${y}.pbf`);
      if (response.status === 200) return { data: response.body };
      if (response.status === 503) return { pauseMs: Number(response.headers['x-cooldown'] ?? 1) * 1000 };
      throw new Error(`tile ${z}/${x}/${y}: ${response.status}`);
    },
  };
}
