export function createBatcher({ size, send }) {
  let buffer = [];
  let sending = Promise.resolve();

  function flush() {
    const batch = buffer;
    buffer = [];
    if (!batch.length) return sending;
    sending = Promise.resolve()
      .then(() => send(batch.map(entry => entry.event)))
      .then(
        receipt => batch.forEach(entry => entry.resolve(receipt)),
        error => batch.forEach(entry => entry.reject(error)),
      );
    return sending;
  }

  return {
    add(event) {
      return new Promise((resolve, reject) => {
        buffer.push({ event, resolve, reject });
        if (buffer.length >= size) flush();
      });
    },
    close: () => flush(),
  };
}
