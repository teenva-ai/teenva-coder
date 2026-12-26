import { limits } from './limits.js';
import { waitFor } from './wait-for.js';

export async function exportCertificate(certificate, { renderer, storage, timers = globalThis }) {
  const { jobId } = await renderer.start({ template: 'certificate', data: certificate });
  const finished = waitFor(renderer.events, 'export.finished', event => event.jobId === jobId, limits.renderMs, timers);
  await storage.reserve(`certificates/${certificate.id}.pdf`);
  const result = await finished;
  return storage.put(`certificates/${certificate.id}.pdf`, result.url);
}
