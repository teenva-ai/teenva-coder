import { readFileSync } from 'node:fs';
import { keepLease } from './lease.js';
import { mapSegments } from './segments.js';

const config = JSON.parse(readFileSync(new URL('../config/worker.json', import.meta.url), 'utf8'));

export class TranscodeTimeout extends Error {}

export async function handleVideo(message, { broker, encoder, clock }) {
  const started = clock.now();
  const stop = keepLease(broker, message, { clock, everyMs: config.heartbeatMs });
  try {
    const parts = await mapSegments(message.segments, config.parallelSegments, segment => encoder.encode(segment, config.preset));
    const accepted = await broker.complete(message.id);
    if (!accepted || clock.now() - started > config.limitMs) {
      throw new TranscodeTimeout(`transcode of ${message.id} timed out`);
    }
    return parts;
  } finally {
    stop();
  }
}
