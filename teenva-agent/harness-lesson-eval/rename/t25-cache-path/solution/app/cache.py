from pathlib import PurePosixPath


class Cache:
    def __init__(self, settings):
        self.folder = PurePosixPath(settings.cache_path)
        self.size = settings.cache_size

    def file_for(self, key):
        return str(self.folder / f'{key}.bin')
