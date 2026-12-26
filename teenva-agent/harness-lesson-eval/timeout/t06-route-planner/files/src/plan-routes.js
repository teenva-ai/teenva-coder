import { loadConfig } from './config.js';

export async function planRoutes(stops, { connect, env = process.env.NODE_ENV }) {
  const config = loadConfig(env);
  const open = async ({ host, port }) => {
    try {
      return await connect({ host, port, timeoutMs: config.connectTimeoutMs });
    } catch (cause) {
      throw new Error('route planning timed out', { cause });
    }
  };

  const located = [];
  for (const stop of stops) {
    const traffic = await open(config.traffic);
    const geocoder = await open(config.geocoder);
    const point = await geocoder.request({ address: stop.address });
    const delay = await traffic.request({ point });
    located.push({ id: stop.id, ...point, delay });
  }
  return assign(located, config.vehicles);
}

export function assign(located, vehicles) {
  const routes = Array.from({ length: Math.min(vehicles, located.length) }, () => []);
  const ordered = [...located].sort((a, b) => a.lat - b.lat || a.lon - b.lon);
  ordered.forEach((stop, index) => routes[index % routes.length].push(stop.id));
  return routes;
}
