from trips.longest import longest
from trips.summary import summary
from units import convert
from units.command import run

assert convert.to_land_miles(1609.344) == 1
assert not hasattr(convert, 'to_miles')
assert run('3218.688 in miles') == '2.0 miles', run('3218.688 in miles')
assert run('3.048 in feet') == '10.0 feet'
assert run('1 in cubits') == 'unknown unit cubits'
assert summary('Lake', 1609.344) == 'Lake: 1.0 mi'
assert longest({'a': 1, 'b': 3218.688}) == ('b', 2)
