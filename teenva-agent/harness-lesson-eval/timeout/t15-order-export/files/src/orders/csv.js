export function csvLine(values) {
  return values.map(value => (/[",\n]/.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : value)).join(',') + '\n';
}
