import queue
import threading

from gallery import config


class ThumbTimeout(Exception):
    pass


class Ticket:
    def __init__(self, name):
        self.name = name
        self.data = None
        self.ready = threading.Event()


class Renderer:
    def __init__(self, scale, cache):
        self._scale = scale
        self._cache = cache
        self._tickets = queue.Queue()
        for _ in range(config.RENDER_THREADS):
            threading.Thread(target=self._work, daemon=True).start()

    def request(self, name):
        ticket = Ticket(name)
        self._tickets.put(ticket)
        return ticket

    def _work(self):
        while True:
            ticket = self._tickets.get()
            ticket.data = self._cache.get(ticket.name)
            if ticket.data is None:
                self._render(ticket)
            ticket.ready.set()

    def _render(self, ticket):
        ticket.data = self._scale(ticket.name, config.THUMB_WIDTH)
        self._cache.put(ticket.name, ticket.data)
