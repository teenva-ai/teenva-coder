import { readFileSync } from 'node:fs';

export const network = JSON.parse(readFileSync(new URL('./network.json', import.meta.url), 'utf8'));

export function proxyFor(hostname) {
  const direct = network.direct.some(rule => (rule.startsWith('.') ? hostname.endsWith(rule) : hostname === rule));
  return direct ? null : network.proxy;
}
