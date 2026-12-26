export function createRouter() {
  const routes = new Map();
  return {
    on(method, path, handler) {
      routes.set(`${method} ${path}`, handler);
    },
    async handle(method, path, body) {
      const handler = routes.get(`${method} ${path}`);
      if (!handler) return { status: 404 };
      return { status: 200, body: await handler(body) };
    },
  };
}
