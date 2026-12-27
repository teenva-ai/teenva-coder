export function encode(message) {
  return `${JSON.stringify(message)}\n`;
}

export function decode(chunk) {
  return JSON.parse(String(chunk));
}
