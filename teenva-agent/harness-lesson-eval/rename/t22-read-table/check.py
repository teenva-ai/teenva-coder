import tabular
from tabular import csvio
from tabular.convert import csv_to_text
from tabular.preview import preview
from jobs.runner import run

TEXT = 'a,b\n1,2\n3,4\n'
ROWS = [{'a': '1', 'b': '2'}, {'a': '3', 'b': '4'}]
assert csvio.read_table(TEXT) == ROWS
assert tabular.read_table(TEXT) == ROWS
assert not hasattr(csvio, 'load_rows') and not hasattr(tabular, 'load_rows')
assert 'read_table' in tabular.__all__ and 'load_rows' not in tabular.__all__
namespace = {}
exec('from tabular import *', namespace)
assert namespace['read_table'](TEXT) == ROWS
assert csv_to_text(TEXT) == 'a=1 b=2\na=3 b=4'
assert preview(TEXT) == {'header': ['a', 'b'], 'rows': ROWS}, preview(TEXT)
assert run('count', TEXT) == 2
assert run('columns', TEXT) == ('a', 'b')
from tabular.selfcheck import broken_examples

assert broken_examples() == 0
