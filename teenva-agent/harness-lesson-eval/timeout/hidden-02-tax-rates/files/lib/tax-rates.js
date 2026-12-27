import { taxService } from './settings.js';

export async function taxRates(regions, { connect }) {
  const rates = {};
  for (const region of regions) {
    const { host, port, family, timeoutMs } = taxService;
    const session = await connect({ host, port, family, timeoutMs });
    rates[region] = await session.get(`/rates/${region}`);
    await session.close();
  }
  return rates;
}
