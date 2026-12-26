export function backoffMs(attempt, baseDelayMs) {
  return baseDelayMs * 3 ** (attempt - 1);
}

export function delayFor(response, attempt, baseDelayMs) {
  if (response.status === 429 && response.body?.retryAfter) {
    return Number(response.body.retryAfter);
  }
  return backoffMs(attempt, baseDelayMs);
}
