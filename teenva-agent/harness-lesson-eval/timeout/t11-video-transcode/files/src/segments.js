export async function mapSegments(segments, parallel, work) {
  const results = new Array(segments.length);
  let next = 0;
  async function lane() {
    while (next < segments.length) {
      const index = next++;
      results[index] = await work(segments[index]);
    }
  }
  await Promise.all(Array.from({ length: parallel }, lane));
  return results;
}
