def preview(source, edits, context=6):
    """One line for each edit, in the order of the list."""
    lines = []
    for edit in edits:
        before = source[max(0, edit.start - context):edit.start]
        removed = source[edit.start:edit.end]
        lines.append(f'{edit.start}: {before}[-{removed}-][+{edit.text}+]'.replace('\n', '\\n'))
    return lines
