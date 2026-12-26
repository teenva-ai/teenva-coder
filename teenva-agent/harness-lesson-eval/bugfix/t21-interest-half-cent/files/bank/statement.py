from bank.interest import yearly_interest
from bank.money import format_money


def statement(name, balance, rate):
    interest = yearly_interest(balance, rate)
    return '\n'.join([
        f'Account {name}',
        f'Balance  {format_money(balance)}',
        f'Interest {format_money(interest)} at {rate}',
        f'Total    {format_money(balance + interest)}',
    ])
