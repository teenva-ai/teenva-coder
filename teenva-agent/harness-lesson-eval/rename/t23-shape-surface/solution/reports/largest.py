from operator import methodcaller


def largest(shapes):
    return max(shapes, key=methodcaller('surface'))
