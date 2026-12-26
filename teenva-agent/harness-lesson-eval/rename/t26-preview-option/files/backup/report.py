def headline(options):
    mode = 'Preview of' if options.get('simulate') else 'Running'
    return f"{mode} backup {options['source']} -> {options['target']}"
