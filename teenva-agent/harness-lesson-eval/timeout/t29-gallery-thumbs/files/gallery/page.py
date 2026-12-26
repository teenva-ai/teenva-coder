from gallery import config
from gallery.renderer import ThumbTimeout


def load_page(names, renderer, limit_s=config.RENDER_LIMIT_S):
    tickets = [renderer.request(name) for name in names]
    images = []
    for ticket in tickets:
        if not ticket.ready.wait(limit_s):
            raise ThumbTimeout(f"{ticket.name}: thumbnail timed out")
        images.append(ticket.data)
    return images
