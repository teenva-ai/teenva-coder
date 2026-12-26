from app.main import start
from app.settings import Settings

assert Settings(cache_path='/x').cache_path == '/x'
assert 'cache_dir' not in Settings.names()
live, test = start('live'), start('test')
assert live['settings'].cache_path == '/mnt/fast/cache', live['settings']
assert live['cache'].file_for('k') == '/mnt/fast/cache/k.bin'
assert live['info'] == ['Cache: /mnt/fast/cache', 'Entries: 5000', 'Log: warning'], live['info']
assert test['info'] == ['Cache: /var/cache/app', 'Entries: 100', 'Log: debug'], test['info']
