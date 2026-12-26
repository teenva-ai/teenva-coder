def day_matches(schedule, date):
    """When both the day and the weekday are given, one of them is enough."""
    if date.month not in schedule.months:
        return False
    day = date.day in schedule.days
    weekday = date.isoweekday() in schedule.weekdays or date.isoweekday() % 7 in schedule.weekdays
    if schedule.any_day or schedule.any_weekday:
        return (schedule.any_day or day) and (schedule.any_weekday or weekday)
    return day or weekday
