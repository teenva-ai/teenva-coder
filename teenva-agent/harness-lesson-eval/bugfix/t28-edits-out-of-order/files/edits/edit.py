from dataclasses import dataclass


@dataclass(frozen=True)
class Edit:
    """Replaces source[start:end] by `text`. With start == end the text is only inserted."""

    start: int
    end: int
    text: str

    def __post_init__(self):
        if not 0 <= self.start <= self.end:
            raise ValueError('invalid edit')
