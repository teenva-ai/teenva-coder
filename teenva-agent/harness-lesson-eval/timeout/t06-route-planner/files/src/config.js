import { readFileSync } from 'node:fs';

const read = name => JSON.parse(readFileSync(new URL(`../config/${name}.json`, import.meta.url), 'utf8'));

export function loadConfig(env) {
  const base = read('default');
  return env === 'production' ? { ...base, ...read('production') } : base;
}
