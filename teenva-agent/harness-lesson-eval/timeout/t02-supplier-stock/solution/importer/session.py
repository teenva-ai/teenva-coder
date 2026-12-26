class ImportSession:
    """Buffers the rows of one supplier and writes them to the stock table."""

    def __init__(self, supplier, store, locks, wait_s, chunk_rows):
        self.supplier = supplier
        self.store = store
        self.locks = locks
        self.chunk_rows = chunk_rows
        self.rows = []
        locks.acquire("stock", supplier, wait_s)

    def add(self, row):
        self.rows.append(row)

    def commit(self):
        try:
            for start in range(0, len(self.rows), self.chunk_rows):
                self.store.upsert(self.supplier, self.rows[start:start + self.chunk_rows])
                self.store.flush()
        finally:
            self.locks.release("stock", self.supplier)
        return len(self.rows)

    def discard(self):
        self.rows.clear()
        self.store.forget(self.supplier)
        self.locks.release("stock", self.supplier)
