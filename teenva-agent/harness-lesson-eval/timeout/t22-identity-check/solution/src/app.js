import { createRouter } from './http/router.js';
import { createVerifier } from './identity/verify.js';

export function createApp({ provider, timers = globalThis }) {
  const router = createRouter();
  const verifier = createVerifier({ provider, timers });

  router.on('GET', '/healthz', async () => 'ok');
  router.on('POST', '/webhooks/kyc/result', async body => ({ known: verifier.finish(body) }));
  router.on('POST', '/webhooks/payments/result', async body => ({ received: body.id }));

  return { handle: router.handle, verifyCustomer: verifier.verifyCustomer };
}
