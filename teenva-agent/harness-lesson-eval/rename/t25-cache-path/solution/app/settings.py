from dataclasses import dataclass, fields


@dataclass(frozen=True)
class Settings:
    cache_path: str = '/tmp/app'
    cache_size: int = 100
    log_level: str = 'info'

    @classmethod
    def names(cls):
        return [field.name for field in fields(cls)]
