export function parseRecord(line) {
  const [type, ...fields] = line.trimEnd().split('|');
  return { type, fields };
}

export function toItem(fields) {
  const [sku, name, stock] = fields;
  return { sku, name, stock: Number.parseInt(stock, 10) };
}
