def average(sensors):
    values = [sensor.read() for sensor in sensors]
    return sum(values) / len(values)
