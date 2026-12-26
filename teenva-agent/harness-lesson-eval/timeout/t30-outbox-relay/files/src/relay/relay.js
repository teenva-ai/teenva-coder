import { settings } from './settings.js';
import { createSequencer } from './sequencer.js';

export async function relayOutbox({ from, to }, { outbox, target, clock }) {
  const sequencer = createSequencer(from, message => target.send({ seq: message.seq, body: message.body }));
  let quietSince = clock.now();
  while (sequencer.position() <= to) {
    const messages = await outbox.read(settings.readSize);
    const before = sequencer.position();
    for (const message of messages) {
      if (message.kind !== 'event') continue;
      await sequencer.accept(message);
    }
    if (sequencer.position() > before) {
      quietSince = clock.now();
      continue;
    }
    if (clock.now() - quietSince >= settings.limitMs) {
      throw new Error('outbox relay timed out');
    }
    await clock.sleep(settings.idlePauseMs);
  }
  return sequencer.position() - from;
}
