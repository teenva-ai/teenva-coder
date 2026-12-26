export function formatQuote(feed, { symbol, price, previous }) {
  const change = ((price - previous) / previous) * 100;
  return `${feed}:${symbol} ${price.toFixed(2)} ${change >= 0 ? '+' : ''}${change.toFixed(1)}%`;
}
