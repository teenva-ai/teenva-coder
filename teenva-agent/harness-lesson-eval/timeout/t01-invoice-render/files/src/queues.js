import { readFileSync } from 'node:fs';

const all = JSON.parse(readFileSync(new URL('../config/queues.json', import.meta.url), 'utf8'));

export function queueSettings(name) {
  const settings = all[name];
  if (!settings) throw new Error(`no queue settings for ${name}`);
  return { ...settings };
}
