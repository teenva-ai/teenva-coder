export function createQueue({ concurrency, handlers }) {
  const waiting = [];
  let active = 0;

  function next() {
    while (active < concurrency && waiting.length) {
      const job = waiting.shift();
      active++;
      Promise.resolve()
        .then(() => handlers[job.type](job.data))
        .then(job.resolve, job.reject)
        .finally(() => {
          active--;
          next();
        });
    }
  }

  return {
    add(type, data) {
      return new Promise((resolve, reject) => {
        waiting.push({ type, data, resolve, reject });
        next();
      });
    },
  };
}
