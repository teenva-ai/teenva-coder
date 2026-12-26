import { toParagraphs } from './paragraphs.js';

const LIMIT_MS = 600_000;
const PAUSE_MS = 60_000;

export async function transcribeEpisode(episode, { speech, clock }) {
  const started = clock.now();
  const taskId = await speech.create({ audio: episode.audioUrl, language: episode.language });
  while (clock.now() - started < LIMIT_MS) {
    const task = await speech.get(taskId);
    if (task.phase === 'READY') return { episode: episode.id, paragraphs: toParagraphs(task.words) };
    if (task.phase === 'ERROR') throw new Error(`transcript of ${episode.id} failed`);
    await clock.sleep(PAUSE_MS);
  }
  throw new Error(`transcript of ${episode.id} timed out`);
}
