from tictactoe.replay import replay


def check(moves, expected):
    got = replay(moves).render()
    assert got == expected, f'{moves}: {got!r}, expected {expected!r}'


check([(0, 0), 'undo'], '...\n...\n...')
check([(0, 0)], 'X..\n...\n...')
check([(0, 0), (1, 1), 'undo'], 'X..\n...\n...')
check([(0, 0), (1, 1), 'undo', (2, 2)], 'X..\n...\n..O')
check([(0, 0), (1, 1), (2, 2), 'undo', 'undo', 'undo'], '...\n...\n...')
