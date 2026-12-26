import { settings } from './settings.js';
import { createSequencer } from './sequencer.js';

export async function relayOutbox({ from, to }, { outbox, target, clock }) {
  const sequencer = createSequencer(from, async message => {
    if (message.kind === 'event') await target.send({ seq: message.seq, body: message.body });
  });
  let quietSince = clock.now();
  while (sequencer.position() <= to) {
    const messages = await outbox.read(settings.readSize);
    const before = sequencer.position();
    for (const message of messages) {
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
