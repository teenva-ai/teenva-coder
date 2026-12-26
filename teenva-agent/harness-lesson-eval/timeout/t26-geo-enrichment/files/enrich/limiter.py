class RateLimiter:
    """Token bucket: `burst` calls at once, refilled at `per_minute`."""

    def __init__(self, per_minute, burst, clock):
        self.rate = per_minute / 60
        self.burst = burst
        self.clock = clock
        self.tokens = float(burst)
        self.updated = clock.now()

    def wait(self):
        now = self.clock.now()
        self.tokens = min(self.burst, self.tokens + (now - self.updated) * self.rate)
        self.updated = now
        if self.tokens < 1:
            pause = (1 - self.tokens) / self.rate
            self.clock.sleep(pause)
            self.updated = self.clock.now()
            self.tokens = 1.0
        self.tokens -= 1
