import { readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync(new URL('../mail.json', import.meta.url), 'utf8'));

export async function mailInvoices(invoices, { openRelay }) {
  let sent = 0;
  for (const invoice of invoices) {
    const relay = await openRelay({ ...config.relay, timeoutMs: config.greetingTimeoutMs });
    await relay.send({ from: config.from, to: invoice.email, subject: `Invoice ${invoice.number}` });
    await relay.quit();
    sent++;
  }
  return sent;
}
