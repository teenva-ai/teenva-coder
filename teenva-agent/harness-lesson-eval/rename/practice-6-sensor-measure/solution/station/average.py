def average(sensors):
    values = [sensor.measure() for sensor in sensors]
    return sum(values) / len(values)
