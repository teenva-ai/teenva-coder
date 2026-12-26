export function toCents(amount) {
  const [whole, part = ''] = String(amount).split('.');
  return Number(whole) * 100 + Number(part.padEnd(2, '0').slice(0, 2));
}
