import { limits } from './limits.js';
import { waitFor } from './wait-for.js';

export async function exportCertificate(certificate, { renderer, storage, timers = globalThis }) {
  const { jobId } = await renderer.start({ template: 'certificate', data: certificate });
  await storage.reserve(`certificates/${certificate.id}.pdf`);
  const result = await waitFor(renderer.events, 'export.completed', event => event.jobId === jobId, limits.renderMs, timers);
  return storage.put(`certificates/${certificate.id}.pdf`, result.url);
}
