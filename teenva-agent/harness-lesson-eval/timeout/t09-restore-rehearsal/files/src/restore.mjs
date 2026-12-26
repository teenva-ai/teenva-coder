import { settings } from './settings.mjs';
import { createCloudApi } from './cloud-api.mjs';

async function untilReady(api, id, clock) {
  const started = clock.now();
  let pause = settings.firstPollMs;
  while (clock.now() - started < settings.limitMs) {
    const instance = await api.describe(id);
    if (instance.state === 'available') return instance;
    await clock.sleep(pause);
    pause *= 2;
  }
  throw new Error(`restore rehearsal timed out after ${settings.limitMs / 1000}s`);
}

export async function rehearse(day, { request, migrate, clock }) {
  const api = createCloudApi(request);
  const id = await api.restore(`${settings.snapshotPrefix}${day}`);
  try {
    const instance = await untilReady(api, id, clock);
    return await migrate(instance.endpoint);
  } finally {
    await api.remove(id);
  }
}
