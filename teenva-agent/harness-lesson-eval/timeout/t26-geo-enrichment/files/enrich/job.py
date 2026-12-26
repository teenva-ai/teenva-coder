import json
from pathlib import Path

from enrich.limiter import RateLimiter

CONFIG = json.loads((Path(__file__).parent.parent / "enrich.json").read_text())


class EnrichTimeout(Exception):
    pass


def lookup(call, row, retries):
    for attempt in range(retries + 1):
        try:
            return call(row["postcode"])
        except ConnectionError:
            if attempt == retries:
                raise


def enrich(rows, call, clock, config=CONFIG):
    provider = config["provider"]
    limiter = RateLimiter(provider["per_minute"], provider["burst"], clock)
    started = clock.now()
    done = []
    for row in rows:
        limiter.wait()
        done.append({**row, "region": lookup(call, row, provider["retries"])})
        if clock.now() - started > config["limit_s"]:
            raise EnrichTimeout(f"enrichment timed out after {len(done)} of {len(rows)} rows")
    return done
