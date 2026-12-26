from configparser import RawConfigParser
from pathlib import Path
from string import Template

from mailer.context import build_context
from mailer.greeting import greeting

FOLDER = Path(__file__).with_name('letters')


def letter(kind, customer, shop='Teashop'):
    context = build_context(customer, shop)
    context['greeting'] = greeting(context)
    subjects = RawConfigParser()
    subjects.read(FOLDER / 'subjects.ini')
    return {
        'to': context['customer_email'],
        'subject': Template(subjects['subjects'][kind]).safe_substitute(context),
        'body': Template((FOLDER / f'{kind}.txt').read_text().strip()).safe_substitute(context),
    }
