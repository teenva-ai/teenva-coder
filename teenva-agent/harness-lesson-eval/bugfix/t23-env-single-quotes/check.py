from envfile.loader import load_env


def check(text, expected, base=None):
    got = load_env(text, base)
    assert got == expected, f'{text!r}: {got}'


check("PASSWORD='pa#ss$word' # database", {'PASSWORD': 'pa#ss$word'})
check("PASSWORD='pa#ss$word'", {'PASSWORD': 'pa#ss$word'})
check("A=1\nB='$A' # x\nC=\"$A#$A\" # y\nD=$A # z", {'A': '1', 'B': '$A', 'C': '1#1', 'D': '1'})
check("A='${HOME}'\nB=\"${HOME}\"", {'A': '${HOME}', 'B': '/root'}, {'HOME': '/root'})
check('A= plain # note', {'A': 'plain'})
check("A=''\nB=\"\"\nC=", {'A': '', 'B': '', 'C': ''})
