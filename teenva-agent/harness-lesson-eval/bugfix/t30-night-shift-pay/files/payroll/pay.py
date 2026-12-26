from payroll.hours import night_hours, worked_hours


def shift_pay(start, end, rate, night_extra=0):
    """Pay for one shift. Hours at night are paid with `night_extra` on top of the rate."""
    return worked_hours(start, end) * rate + night_hours(start, end) * night_extra


def week_pay(shifts, rate, night_extra=0):
    return sum(shift_pay(start, end, rate, night_extra) for start, end in shifts)
