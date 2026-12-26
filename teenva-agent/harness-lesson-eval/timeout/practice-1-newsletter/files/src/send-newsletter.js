import { readFileSync } from 'node:fs';
import { sendInBatches } from './mailer.js';

const config = JSON.parse(readFileSync(new URL('../config/newsletter.json', import.meta.url), 'utf8'));

export async function sendNewsletter({ subscription, readers, smtp, clock }) {
  const started = clock.now();
  for (;;) {
    const left = config.limitMs - (clock.now() - started);
    const message = left > 0 ? await subscription.next({ topic: config.topic, waitMs: left }) : null;
    if (!message) throw new Error('newsletter timed out');
    if (message.type !== config.approvedType) continue;
    return sendInBatches(message.campaign, await readers.list(message.campaign.list), smtp, config.mailsPerBatch);
  }
}
