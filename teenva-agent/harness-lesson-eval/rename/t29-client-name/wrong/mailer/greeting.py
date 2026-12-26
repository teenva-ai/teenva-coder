def greeting(context):
    first, *_ = context.get('client_name', 'customer').split()
    return f'Dear {first},'
