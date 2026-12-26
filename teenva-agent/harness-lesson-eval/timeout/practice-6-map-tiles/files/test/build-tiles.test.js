import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTiles } from '../src/build-tiles.js';
import { tilesFor } from '../src/grid.js';

test('covers the whole zoom level', () => {
  assert.equal(tilesFor(2).length, 16);
});

test('collects every tile', async () => {
  const http = { get: async path => ({ status: 200, body: path }) };
  const tiles = await buildTiles(1, { http, clock: { now: () => 0, sleep: async () => {} } });
  assert.equal(tiles.get('1/1/0'), '/tiles/1/1/0.pbf');
});
