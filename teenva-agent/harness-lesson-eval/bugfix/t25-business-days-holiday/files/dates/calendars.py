from datetime import date

HOLIDAYS = {
    'nl': [date(2025, 4, 21), date(2025, 5, 5), date(2025, 12, 25), date(2025, 12, 26)],
    'uk': [date(2025, 4, 18), date(2025, 4, 21), date(2025, 5, 5), date(2025, 12, 25), date(2025, 12, 26)],
    'none': [],
}


def holidays_for(country):
    if country not in HOLIDAYS:
        raise KeyError(f'no calendar for {country}')
    return HOLIDAYS[country]
