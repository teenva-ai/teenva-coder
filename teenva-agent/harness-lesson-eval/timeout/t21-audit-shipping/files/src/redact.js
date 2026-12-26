const PRIVATE = new Set(['password', 'token', 'ssn']);

export function redact(event) {
  return Object.fromEntries(Object.entries(event).map(([key, value]) => [key, PRIVATE.has(key) ? '***' : value]));
}
