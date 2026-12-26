import contextlib
import io

from backup.cli import main
from backup.rsync import rsync_command
from backup.schedule import run_jobs
from backup.wizard import run_wizard

RSYNC = ['rsync', '--archive', '--delete', '--dry-run']
plan = main(['/data', '--preview'])
assert plan == {'headline': 'Preview of backup /data -> /backup', 'commands': [[*RSYNC, '/data', '/backup']]}, plan
assert main(['/data'])['headline'] == 'Running backup /data -> /backup'
assert rsync_command('a', 'b', True) == [*RSYNC, 'a', 'b']
with contextlib.redirect_stderr(io.StringIO()):
    try:
        main(['/data', '--dry-run'])
    except SystemExit:
        pass
    else:
        raise AssertionError('the old option still works')
    jobs = run_jobs()
    assert jobs['check']['commands'] == [[*RSYNC, '/home/photos', '/mnt/check']]
    assert jobs['photos']['commands'][1] == ['prune', '/backup', '30']
    assert run_wizard('/data', {'simulate': True, 'preview': True}) == plan
