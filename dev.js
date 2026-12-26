const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 8000,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    const path = pathname === "/" ? "/index.html" : pathname;
    const file = Bun.file(import.meta.dir + path);
    if (!/^\/((vendor|lib)\/)?[\w-][\w.-]*$/.test(path) || !await file.exists()) {
      return new Response("No encontrado", { status: 404 });
    }
    return new Response(file);
  }
});

console.log("http://127.0.0.1:" + server.port + "/");
