export function encode(message) {
  return JSON.stringify(message);
}

export function decode(chunk) {
  return JSON.parse(String(chunk));
}
