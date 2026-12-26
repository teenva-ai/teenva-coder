import { createPool } from './pool.js';
import { shutdown } from './shutdown.js';

export function startWorker({ clock, metrics, connections }) {
  const pool = createPool({ clock });
  pool.every('metrics-flush', 10_000, () => metrics.flush());
  return {
    submit: (name, work) => pool.submit(name, work),
    shutdown: () => shutdown(pool, { clock, connections }),
  };
}
