import { FORECAST_TIMEOUT_MS } from './limits.js';
import { encode, decode } from './wire.js';

export function forecast(socket, site, hours, { timers = globalThis } = {}) {
  return new Promise((resolve, reject) => {
    const timer = timers.setTimeout(() => reject(new Error(`forecast for ${site} timed out`)), FORECAST_TIMEOUT_MS);
    socket.once('data', chunk => {
      timers.clearTimeout(timer);
      resolve(decode(chunk));
    });
    socket.write(encode({ site, hours }));
  });
}
