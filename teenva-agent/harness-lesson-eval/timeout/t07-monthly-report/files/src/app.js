import { readFileSync } from 'node:fs';
import { createQueue } from './queue.js';
import { renderChart } from './jobs/chart.js';
import { buildReport } from './jobs/report.js';

const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));

export function createApp({ sales, canvas, timers = globalThis }) {
  const queue = createQueue({
    concurrency: config.concurrency,
    handlers: {
      report: data => buildReport(data, { queue, sales, config, timers }),
      chart: data => renderChart(data, canvas),
    },
  });
  return {
    requestReport: month => queue.add('report', { month }),
    requestChart: data => queue.add('chart', data),
  };
}
