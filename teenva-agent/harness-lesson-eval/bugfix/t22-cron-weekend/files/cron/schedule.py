from dataclasses import dataclass

from cron.fields import parse_field


@dataclass(frozen=True)
class Schedule:
    """The parts of a cron line. Weekdays count from Monday = 1, and Sunday is 0 or 7."""

    minutes: set
    hours: set
    days: set
    months: set
    weekdays: set
    any_day: bool
    any_weekday: bool


def parse_schedule(line):
    minute, hour, day, month, weekday = line.split()
    return Schedule(
        minutes=parse_field(minute, 0, 59),
        hours=parse_field(hour, 0, 23),
        days=parse_field(day, 1, 31),
        months=parse_field(month, 1, 12),
        weekdays=parse_field(weekday, 0, 7),
        any_day=day == '*',
        any_weekday=weekday == '*',
    )
