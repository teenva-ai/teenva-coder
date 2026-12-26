from datetime import datetime, time, timedelta

from cron.match import day_matches
from cron.schedule import parse_schedule

SEARCH_DAYS = 366 * 4


def next_runs(line, after, count):
    """The first `count` times after `after` at which the job runs."""
    schedule = parse_schedule(line)
    runs = []
    for offset in range(SEARCH_DAYS + 1):
        date = after.date() + timedelta(days=offset)
        if not day_matches(schedule, date):
            continue
        for hour in sorted(schedule.hours):
            for minute in sorted(schedule.minutes):
                run = datetime.combine(date, time(hour, minute))
                if run > after:
                    runs.append(run)
                if len(runs) == count:
                    return runs
    return runs
