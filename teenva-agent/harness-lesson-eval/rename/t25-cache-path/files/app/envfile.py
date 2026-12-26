def read_env(path):
    values = {}
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith('#'):
            name, value = line.split('=', 1)
            values[name] = value
    return values
