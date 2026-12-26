export async function renderChart({ rows, width }, canvas) {
  const highest = Math.max(1, ...rows.map(row => row.total));
  const bars = await Promise.all(rows.map(row => canvas.bar(row.name, Math.round((row.total / highest) * width))));
  return bars.join('');
}
