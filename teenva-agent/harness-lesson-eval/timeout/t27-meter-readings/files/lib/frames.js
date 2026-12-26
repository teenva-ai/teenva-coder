export function encode(type, fields = {}) {
  return [type, ...Object.entries(fields).map(([key, value]) => `${key}=${value}`)].join(' ');
}

export function decode(text) {
  const [type, ...pairs] = text.split(' ');
  return { type, ...Object.fromEntries(pairs.map(pair => pair.split('='))) };
}
