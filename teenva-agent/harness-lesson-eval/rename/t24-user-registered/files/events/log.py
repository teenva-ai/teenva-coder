import json


class EventLog:
    def __init__(self, lines=()):
        self.lines = list(lines)

    def append(self, event, data):
        self.lines.append(json.dumps({'event': event, 'data': data}))

    def entries(self):
        for line in self.lines:
            entry = json.loads(line)
            yield entry['event'], entry['data']
