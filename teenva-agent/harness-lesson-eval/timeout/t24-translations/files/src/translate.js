import { readFileSync } from 'node:fs';
import { createTranslateApi } from './translate-api.js';

const config = JSON.parse(readFileSync(new URL('../config/translation.json', import.meta.url), 'utf8'));

export async function translateText(text, target, { http, clock }) {
  const api = createTranslateApi(http, config.baseUrl);
  const deadline = clock.now() + config.limitMs;
  const id = await api.submit(text, target);
  let pause = config.firstPauseMs;
  while (clock.now() + pause <= deadline) {
    await clock.sleep(pause);
    const job = await api.lookup(id);
    if (job.status === 'succeeded') return job.output.text;
    if (job.status === 'failed') throw new Error(`translation failed: ${job.reason}`);
    pause *= config.pauseFactor;
  }
  throw new Error(`translation to ${target} timed out`);
}
