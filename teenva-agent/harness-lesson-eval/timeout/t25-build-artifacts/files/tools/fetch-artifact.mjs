import { artifactUrl } from './sources.mjs';
import { network, proxyFor } from './proxy.mjs';

export async function fetchArtifact({ source, name, version }, { request }) {
  const url = artifactUrl(source, name, version);
  const options = { url: url.href, proxy: proxyFor(url.hostname), timeoutMs: network.timeoutMs };
  const parts = [];
  try {
    const { size } = await request({ ...options, method: 'HEAD' });
    for (let from = 0; from < size; from += network.chunkBytes) {
      const to = Math.min(size, from + network.chunkBytes) - 1;
      parts.push(await request({ ...options, method: 'GET', range: [from, to] }));
    }
  } catch (cause) {
    throw new Error(`download of ${name}@${version} timed out`, { cause });
  }
  return Buffer.concat(parts);
}
