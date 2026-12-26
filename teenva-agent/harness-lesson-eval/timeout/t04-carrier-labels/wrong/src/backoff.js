export function backoffMs(attempt, baseDelayMs) {
  return baseDelayMs * 2 ** (attempt - 1);
}

export function delayFor(response, attempt, baseDelayMs) {
  if (response.status === 429 && response.body?.retryAfter) {
    return Number(response.body.retryAfter) * 1000;
  }
  return backoffMs(attempt, baseDelayMs);
}
