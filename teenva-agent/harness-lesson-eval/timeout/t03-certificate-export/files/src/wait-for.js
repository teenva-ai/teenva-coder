export function waitFor(emitter, name, matches, ms, timers) {
  return new Promise((resolve, reject) => {
    const onEvent = event => {
      if (!matches(event)) return;
      timers.clearTimeout(timer);
      emitter.off(name, onEvent);
      resolve(event);
    };
    const timer = timers.setTimeout(() => {
      emitter.off(name, onEvent);
      reject(new Error('export timed out'));
    }, ms);
    emitter.on(name, onEvent);
  });
}
