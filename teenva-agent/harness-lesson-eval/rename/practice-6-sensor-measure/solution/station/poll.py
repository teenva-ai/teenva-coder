def poll(sensors, log):
    for name, sensor in sensors.items():
        reader = getattr(sensor, 'measure', None)
        if reader is None:
            log.write(f'{name}: no data')
        else:
            log.write(f'{name}: {reader()} {sensor.unit}'.strip())
    return log.read()
