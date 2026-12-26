export async function renderChart({ rows, width }, canvas) {
  const highest = Math.max(1, ...rows.map(row => row.total));
  const bars = [];
  for (const row of rows) {
    bars.push(await canvas.bar(row.name, Math.round((row.total / highest) * width)));
  }
  return bars.join('');
}
