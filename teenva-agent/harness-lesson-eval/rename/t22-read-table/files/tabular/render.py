def to_text(rows):
    return '\n'.join(' '.join(f'{key}={value}' for key, value in row.items()) for row in rows)
