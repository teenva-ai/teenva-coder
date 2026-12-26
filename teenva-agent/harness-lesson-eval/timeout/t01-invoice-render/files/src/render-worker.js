import { queueSettings } from './queues.js';
import { loadFonts } from './fonts.js';

export class RenderTimeout extends Error {}

export async function renderNext({ channel, assets, pdf, clock = Date }) {
  const { queue, prefetch, limitMs } = queueSettings('render');
  const started = clock.now();
  const left = () => limitMs - (clock.now() - started);

  const fonts = await loadFonts(assets);
  await channel.prefetch(prefetch);
  const message = await channel.get(queue, { waitMs: left() });
  if (!message || left() <= 0) {
    throw new RenderTimeout(`invoice render timed out after ${limitMs}ms`);
  }

  const invoice = JSON.parse(message.body);
  const file = await pdf.render(invoice, { fonts });
  await channel.ack(message);
  return { invoice: invoice.id, file };
}
