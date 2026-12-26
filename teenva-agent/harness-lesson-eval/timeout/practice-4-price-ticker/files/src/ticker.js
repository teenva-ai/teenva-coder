import { readFileSync } from 'node:fs';
import { formatQuote } from './format.js';

const config = JSON.parse(readFileSync(new URL('../config/feeds.json', import.meta.url), 'utf8'));

export async function readTicker({ connect }) {
  const lines = [];
  for (const feed of config.feeds) {
    const socket = await connect({ host: feed.host, port: feed.port, timeoutMs: config.connectMs });
    if (!socket) throw new Error('price ticker timed out');
    for (const quote of await socket.snapshot()) lines.push(formatQuote(feed.name, quote));
  }
  return lines;
}
