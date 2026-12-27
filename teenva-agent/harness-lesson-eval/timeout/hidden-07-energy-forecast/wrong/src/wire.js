export function encode(message) {
  return Buffer.from(JSON.stringify(message));
}

export function decode(chunk) {
  return JSON.parse(String(chunk));
}
