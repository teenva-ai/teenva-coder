MODELS = {}


class Reference:
    def __init__(self, target, column=None):
        self.target = target
        self.column = column or f'{target.lower()}_id'


class Model:
    columns = ()
    table_name = None
    parent = None

    def __init_subclass__(cls):
        MODELS[cls.__name__] = cls

    def __init__(self, **values):
        self.__dict__.update(values)

    @classmethod
    def table(cls):
        return cls.table_name or cls.__name__.lower() + 's'

    @classmethod
    def all_columns(cls):
        return ['id', *([cls.parent.column] if cls.parent else []), *cls.columns]

    @classmethod
    def find(cls, db, where='1=1', values=()):
        names = cls.all_columns()
        rows = db.execute(f"SELECT {', '.join(names)} FROM {cls.table()} WHERE {where} ORDER BY id", values)
        return [cls(**dict(zip(names, row))) for row in rows]

    def children(self, db, model_name):
        model = MODELS[model_name]
        return model.find(db, f'{model.parent.column} = ?', (self.id,))
