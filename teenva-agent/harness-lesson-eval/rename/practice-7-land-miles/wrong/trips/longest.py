from units import convert


def longest(trips):
    name = max(trips, key=trips.get)
    return name, convert.to_land_miles(trips[name])
