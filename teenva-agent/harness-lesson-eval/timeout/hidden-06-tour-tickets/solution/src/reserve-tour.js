import { gateway } from './gateway.js';

export async function reserveTour(tour, people, { send }) {
  const availability = await send({
    url: `${gateway.url}/${gateway.tenant}/tours/${tour}`,
    headers: { accept: 'application/json', 'x-tenant': gateway.tenant },
    timeoutMs: gateway.timeoutMs,
  });
  if (availability.free < people) return { ok: false };
  const booking = await send({
    url: `${gateway.url}/${gateway.tenant}/tours/${tour}/bookings`,
    headers: { accept: 'application/json', 'x-tenant': gateway.tenant },
    body: { people },
    timeoutMs: gateway.timeoutMs,
  });
  return { ok: true, id: booking.id };
}
