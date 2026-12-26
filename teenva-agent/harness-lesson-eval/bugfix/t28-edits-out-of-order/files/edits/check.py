def find_overlap(edits):
    """The first pair of edits that change the same text, or None."""
    ordered = sorted(edits, key=lambda edit: (edit.start, edit.end))
    for first, second in zip(ordered, ordered[1:]):
        if second.start < first.end:
            return first, second
    return None
