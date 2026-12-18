import { archiveRoutes } from "./archive.mjs";

const root = new URL("../dist/viewer/", import.meta.url);
const assets = new Map([
  ["/", "index.html"],
  ["/viewer.css", "viewer.css"],
  ["/upweb.css", "upweb.css"],
  ["/app.mjs", "app.mjs"],
  ...[400, 600].map((weight) => {
    const path = `fonts/ibm-plex-sans-latin-${weight}-normal.woff2`;
    return [`/${path}`, path];
  }),
  ["/fonts/LICENSE", "fonts/LICENSE"],
  ["/replay/ui.js", "replay/ui.js"],
  ["/replay/sw.js", "replay/sw.js"],
  ["/replay/LICENSE", "replay/LICENSE"],
]);

export function viewerServer({
  port = Number(Bun.env.PORT ?? 3000),
  hostname = Bun.env.HOST ?? "127.0.0.1",
  ...options
} = {}) {
  const route = archiveRoutes(options);
  return Bun.serve({
    port,
    hostname,
    fetch(request) {
      if (!["GET", "HEAD"].includes(request.method))
        return new Response(null, {
          status: 405,
          headers: { Allow: "GET, HEAD" },
        });
      const path = new URL(request.url).pathname;
      const meta = /^\/api\/block\/([1-9]\d{0,14})$/.exec(path);
      if (meta) return route(request, meta[1], true);
      const archive = /^\/archive\/([1-9]\d{0,14})\.wacz$/.exec(path);
      if (archive) return route(request, archive[1], false);
      const asset = assets.get(path);
      if (!asset) return new Response("Not found", { status: 404 });
      const file = Bun.file(new URL(asset, root));
      const headers = {
        "Content-Type": file.type,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      };
      if (path.endsWith("/sw.js"))
        headers["Service-Worker-Allowed"] = "/replay/";
      return new Response(request.method === "HEAD" ? null : file, { headers });
    },
  });
}

if (import.meta.main) console.log(`rwp-na listening at ${viewerServer().url}`);
