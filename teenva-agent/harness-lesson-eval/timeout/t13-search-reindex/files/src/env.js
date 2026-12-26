import { readFileSync } from 'node:fs';

export function readEnv(name) {
  const text = readFileSync(new URL(`../config/${name}.env`, import.meta.url), 'utf8');
  const values = {};
  for (const line of text.split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) values[line.slice(0, at)] = line.slice(at + 1);
  }
  return values;
}
