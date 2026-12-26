export function keepLease(broker, message, { clock, everyMs }) {
  const timer = clock.setInterval(() => {
    broker.extend(message.id);
  }, everyMs);
  return () => clock.clearInterval(timer);
}
