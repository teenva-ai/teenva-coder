export function tilesFor(zoom) {
  const side = 2 ** zoom;
  return Array.from({ length: side * side }, (_, i) => [zoom, i % side, Math.floor(i / side)]);
}
