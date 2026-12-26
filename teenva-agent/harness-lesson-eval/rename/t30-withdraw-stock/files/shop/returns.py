from stock import Inventory


def write_off(inventory: Inventory, damaged):
    take = inventory.remove
    for item in damaged:
        take(item, 1)
    return sum(inventory.counts.values())
