from payroll.hours import worked_hours


def overtime_hours(shifts, weekly_hours=40):
    """The hours above the weekly hours of the contract."""
    return max(0, sum(worked_hours(start, end) for start, end in shifts) - weekly_hours)
