from configparser import ConfigParser
from pathlib import Path


def text_for(task_name, **values):
    config = ConfigParser()
    config.read(Path(__file__).with_name('texts.ini'))
    texts = config['texts']
    return texts.get(task_name, texts['default']).format(**values)
