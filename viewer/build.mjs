import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import copy from "../copy/render.cjs";

const root = new URL("../", import.meta.url);
const dest = new URL("dist/viewer/", root);
const host = new URL("dist/viewer-replay-host/", root);
const readVersion = async (manifest) =>
  JSON.parse(await readFile(new URL(manifest, root), "utf8")).version;
// Shown in the viewer menu and the front-page footer.
const buildInfo = {
  version: await readVersion("package.json"),
  commit: execFileSync("git", ["rev-parse", "--short=7", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
  replayWebPage: await readVersion("node_modules/replaywebpage/package.json"),
};
async function copyAsset(from, to, target) {
  const source = new URL(from, root);
  const output = new URL(to, target);
  if (from.endsWith(".html")) {
    try {
      const html = await readFile(source, "utf8");
      const rendered = copy.renderCopyHtml(html);
      await writeFile(output, rendered.replace(/\{\{build:(\w+)\}\}/g, (_match, key) => buildInfo[key]));
      return;
    } catch (cause) {
      throw new Error(`Could not render UI copy in ${from}`, { cause });
    }
  }
  return copyFile(source, output);
}
await Promise.all(
  ["isolated-replay/", "replay/", "fonts/"].map((path) =>
    mkdir(new URL(path, dest), { recursive: true }),
  ),
);
await mkdir(new URL("player/", host), { recursive: true });
const result = await Bun.build({
  entrypoints: [new URL("viewer/app.mjs", root).pathname],
  naming: { entry: "app.js", chunk: "chunks/[name]-[hash].[ext]" },
  splitting: true,
  outdir: dest.pathname,
  target: "browser",
  minify: true,
});
if (!result.success)
  throw new AggregateError(result.logs, "Viewer bundle failed");

const bridge = await Bun.build({
  entrypoints: [new URL("viewer/replay-bridge.mjs", root).pathname],
  naming: "bridge.js",
  outdir: host.pathname,
  target: "browser",
  minify: true,
});
if (!bridge.success) throw new AggregateError(bridge.logs, "Replay host bundle failed");

const assets = {
  "viewer/index.html": "index.html",
  "viewer/_redirects": "_redirects",
  "viewer/viewer-headers": "_headers",
  "viewer/replay-retire.js": "replay/retire.js",
  "viewer/viewer.css": "viewer.css",
  "static/upweb.css": "upweb.css",
  "node_modules/replaywebpage/ui.js": "isolated-replay/ui.js",
  "node_modules/replaywebpage/sw.js": "isolated-replay/wabac.js",
  "viewer/replay-isolation.js": "isolated-replay/sw.js",
  "node_modules/replaywebpage/LICENSE": "isolated-replay/LICENSE",
  "node_modules/@fontsource/ibm-plex-sans/LICENSE": "fonts/LICENSE",
  ...Object.fromEntries(
    [400, 600].map((weight) => {
      const file = `ibm-plex-sans-latin-${weight}-normal.woff2`;
      return [
        `node_modules/@fontsource/ibm-plex-sans/files/${file}`,
        `fonts/${file}`,
      ];
    }),
  ),
};
await Promise.all(
  Object.entries(assets).map(([from, to]) =>
    copyAsset(from, to, dest),
  ),
);

// Keep the old script path as an inert worker, including requests from old
// ReplayWeb.page tabs for /replay/sw.js?serveIndex=1. Do not redirect this URL:
// browsers reject redirects when updating a registered service worker script.
await copyFile(new URL("viewer/replay-retire.js", root), new URL("replay/sw.js", dest));

const hostAssets = {
  "viewer/replay-bridge.html": "index.html",
  "viewer/replay-not-found.html": "404.html",
  "viewer/replay-player.html": "player/index.html",
  "viewer/replay-player.js": "player/recover.js",
  "viewer/replay-headers": "_headers",
  "viewer/replay-bridge.css": "bridge.css",
  "node_modules/replaywebpage/ui.js": "ui.js",
  "node_modules/replaywebpage/sw.js": "player/sw.js",
  "node_modules/replaywebpage/LICENSE": "LICENSE",
};
await Promise.all(Object.entries(hostAssets).map(([from, to]) =>
  copyAsset(from, to, host),
));

await copyFile(new URL("node_modules/replaywebpage/ui.js", root), new URL("player/ui.js", host));
