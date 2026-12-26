from payroll.hours import night_hours, worked_hours
from payroll.pay import week_pay


def pay_slip(name, shifts, rate, night_extra=0):
    hours = sum(worked_hours(start, end) for start, end in shifts)
    night = sum(night_hours(start, end) for start, end in shifts)
    return [
        f'Name: {name}',
        f'Hours: {hours:g}',
        f'Night hours: {night:g}',
        f'Pay: {week_pay(shifts, rate, night_extra):.2f}',
    ]
