import { copyFile, mkdir } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const dest = new URL("dist/viewer/", root);
await Promise.all(
  ["replay/", "fonts/"].map((path) =>
    mkdir(new URL(path, dest), { recursive: true }),
  ),
);
const assets = {
  "viewer/index.html": "index.html",
  "viewer/viewer.css": "viewer.css",
  "viewer/app.mjs": "app.mjs",
  "static/upweb.css": "upweb.css",
  "node_modules/replaywebpage/ui.js": "replay/ui.js",
  "node_modules/replaywebpage/sw.js": "replay/sw.js",
  "node_modules/replaywebpage/LICENSE": "replay/LICENSE",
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
    copyFile(new URL(from, root), new URL(to, dest)),
  ),
);
