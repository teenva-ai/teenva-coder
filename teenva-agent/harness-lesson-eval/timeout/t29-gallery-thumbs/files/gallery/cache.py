class ThumbCache:
    def __init__(self):
        self._files = {}

    def get(self, name):
        return self._files.get(name)

    def put(self, name, data):
        self._files[name] = data
