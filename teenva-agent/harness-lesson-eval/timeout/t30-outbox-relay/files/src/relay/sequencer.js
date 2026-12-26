export function createSequencer(first, deliver) {
  const held = new Map();
  let expected = first;
  return {
    async accept(message) {
      if (message.seq < expected) return;
      held.set(message.seq, message);
      while (held.has(expected)) {
        const next = held.get(expected);
        held.delete(expected);
        await deliver(next);
        expected++;
      }
    },
    position: () => expected,
    holding: () => held.size,
  };
}
