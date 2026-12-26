def apply_edits(source, edits):
    """Apply edits that do not overlap. All positions refer to the text before the first edit.

    Texts that are inserted at the same position appear in the order of the list.
    """
    result = source
    for edit in reversed(sorted(edits, key=lambda edit: (edit.start, edit.end))):
        result = result[:edit.start] + edit.text + result[edit.end:]
    return result
