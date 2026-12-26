const MARKETS = { 'eu-north': 'SE', 'eu-west': 'FR', 'us-east': 'US', 'ap-south': 'IN' };

export function marketOf(region) {
  const id = region.trim().toLowerCase();
  if (!MARKETS[id]) throw new Error(`unknown region ${region}`);
  return { id, country: MARKETS[id] };
}
