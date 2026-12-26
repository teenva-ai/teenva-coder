import { decode, encode } from './frames.js';

export async function openSession(link, config) {
  await link.send(encode('HELLO', { reader: config.readerId, proto: config.protocol }));
  const answer = await link.receive({ waitMs: config.handshakeMs });
  if (answer === null) throw new Error('opening the session timed out');
  const welcome = decode(answer);
  if (welcome.type !== 'WELCOME') throw new Error(`unexpected ${welcome.type}`);
  await link.send(encode('SUBSCRIBE', { topic: 'readings', window: config.window }));

  return {
    async *readings() {
      for (;;) {
        const text = await link.receive({ waitMs: config.idleMs });
        if (text === null) throw new Error('reading the meters timed out');
        const frame = decode(text);
        if (frame.type === 'BYE') return;
        yield { meter: frame.meter, kwh: Number(frame.kwh) };
        await link.send(encode('ACK', { meter: frame.meter }));
      }
    },
  };
}
