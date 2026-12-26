def greeting(context):
    first, *_ = context.get('customer_name', 'customer').split()
    return f'Dear {first},'
