import { DOOR_TIMEOUT_MS, OPEN_STATES } from './constants.js';

export async function openDoor(controller, doorId, { timers = globalThis } = {}) {
  const opened = new Promise((resolve, reject) => {
    const timer = timers.setTimeout(() => {
      controller.off('state', onState);
      reject(new Error(`door ${doorId} timed out`));
    }, DOOR_TIMEOUT_MS);
    function onState(event) {
      if (event.doorId !== doorId || !OPEN_STATES.includes(event.state)) return;
      timers.clearTimeout(timer);
      controller.off('state', onState);
      resolve(event.state);
    }
    controller.on('state', onState);
  });
  await controller.send({ doorId, command: 'open' });
  return opened;
}
