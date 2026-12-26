import { createTileClient } from './tile-client.js';
import { tilesFor } from './grid.js';

const LIMIT_MS = 1_200_000;

export async function buildTiles(zoom, { http, clock }) {
  const client = createTileClient(http);
  const deadline = clock.now() + LIMIT_MS;
  const built = new Map();
  for (const [z, x, y] of tilesFor(zoom)) {
    let result = await client.tile(z, x, y);
    while (!result.data) {
      if (clock.now() + result.pauseMs > deadline) throw new Error('tile build timed out');
      await clock.sleep(result.pauseMs);
      result = await client.tile(z, x, y);
    }
    built.set(`${z}/${x}/${y}`, result.data);
  }
  return built;
}
