import signal, sys
signal.alarm(4)
sys.path.insert(0, '.')
from urllib.parse import parse_qs, urlparse
from helpdesk import importer
t = [0.0]
def get(path):
    t[0] += 0.6
    q = parse_qs(urlparse(path).query)
    size, at = min(50, int(q.get('limit', ['50'])[0])), int(q.get('offset', ['0'])[0])
    return {'tickets': [{'id': n} for n in range(at, min(430, at + size))], 'more': at + size < 430}
saved = set()
def save(ticket): t[0] += 0.02; saved.add(ticket['id'])
importer.import_tickets('acme', get, save, lambda: t[0])
assert len(saved) == 430 and t[0] <= 90
t[0] = 0.0
def endless(path): t[0] += 1; return {'tickets': [{'id': t[0]}], 'more': True}
try: importer.import_tickets('acme', endless, lambda x: None, lambda: t[0])
except Exception: pass
assert t[0] <= 95, 'limit raised'
