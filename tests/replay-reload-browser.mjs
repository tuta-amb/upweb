import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { firefox } from "playwright-core";

const fixture = resolve(process.env.UPWEB_OUTPUT || "tests/fixtures");
const source = JSON.parse(await readFile(join(fixture, "capture.json"), "utf8")).url;
const archive = await readFile(join(fixture, "archive.wacz"));
const fixtureModules = new Map(await Promise.all([
  ["/replay.mjs", "../viewer/replay.mjs", "text/javascript"],
  ["/copy/runtime.mjs", "../copy/runtime.mjs", "text/javascript"],
  ["/copy/strings.json", "../copy/strings.json", "application/json"],
].map(async ([path, file, type]) => [path, { type, body: await readFile(new URL(file, import.meta.url)) }])));
const dist = resolve("dist/viewer-replay-host");
const headers = new Map();
let pattern;
for (const line of (await readFile(join(dist, "_headers"), "utf8")).split("\n")) {
  if (line.startsWith("/")) pattern = line.trim();
  if (line.trim().startsWith("Content-Security-Policy: ")) {
    headers.set(pattern, line.trim().slice("Content-Security-Policy: ".length));
  }
}
assert.equal(headers.get("/"), "frame-ancestors https://rwp-na.stag.lol");
assert.equal(headers.get("/index.html"), headers.get("/"));
assert.equal(headers.get("/player/index.html"), headers.get("/player/"));
const html = "text/html; charset=utf-8";
const js = "text/javascript";
const types = new Map(Object.entries({
  "/": html, "/bridge.css": "text/css", "/bridge.js": js, "/ui.js": js,
  "/player/": html, "/player/recover.js": js, "/player/sw.js": js, "/player/ui.js": js,
}));
const navigations = [];
const host = createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, hostOrigin);
  assert.equal(req.headers.authorization, undefined);
  if (pathname === "/player/") navigations.push({
    hard: req.headers["cache-control"] === "no-cache", retry: searchParams.has("upweb-replay-retry"),
  });
  const type = types.get(pathname);
  if (!type) return res.writeHead(404, { "Content-Type": html }).end(await readFile(join(dist, "404.html")));
  const filename = pathname.endsWith("/") ? `${pathname}index.html` : pathname;
  let body = await readFile(join(dist, filename));
  const responseHeaders = { "Content-Type": type, "X-Frame-Options": "SAMEORIGIN" };
  const csp = headers.get(pathname)?.replace("https://rwp-na.stag.lol", viewerOrigin);
  if (csp) responseHeaders["Content-Security-Policy"] = csp;
  if (pathname === "/") body = body.toString().replace("https://rwp-na.stag.lol", viewerOrigin);
  res.writeHead(200, responseHeaders).end(body);
});
const viewer = createServer((req, res) => {
  // The fixture serves the source module directly, whereas production bundles
  // its registry imports with the viewer. Serve that same dependency graph here.
  const module = fixtureModules.get(req.url);
  if (module) return res.writeHead(200, { "Content-Type": module.type }).end(module.body);
  if (req.url === "/fixture.wacz") return res.end(archive);
  if (req.url !== "/") return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": html }).end(`<!doctype html><title>Isolated replay fixture</title>
    <main></main><output></output><style>iframe{width:100%;height:80vh;border:0}</style>
    <script type="module">
      import { bridgeURL, mountCrossOrigin } from './replay.mjs';
      const archive = await (await fetch('./fixture.wacz')).blob();
      await mountCrossOrigin(document.querySelector('main'), bridgeURL(${JSON.stringify(`${hostOrigin}/`)}), {
        archive, source: ${JSON.stringify(source)}, signal: new AbortController().signal,
      });
      document.querySelector('output').textContent = 'Bridge handshake complete';
    </script>`);
});
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}
const [hostOrigin, viewerOrigin] = await Promise.all([listen(host), listen(viewer)]);
const profile = await mkdtemp(join(tmpdir(), "upweb-firefox-reload-"));
// Use Gecko's WebDriver BiDi directly: the Playwright Firefox transport can
// race nested-frame replacements during the very reload this test exercises.
const child = spawn(process.env.FIREFOX || firefox.executablePath(), [
  "--headless", "--no-remote", "--profile", profile, "--remote-debugging-port", "0",
], { stdio: ["ignore", "ignore", "pipe"] });
let socket;
try {
  const endpoint = await new Promise((resolve, reject) => {
    let stderr = "";
    const timeout = setTimeout(() => reject(new Error(`Firefox BiDi did not start: ${stderr}`)), 15_000);
    child.once("error", (error) => { clearTimeout(timeout); reject(error); });
    child.once("exit", (code) => { clearTimeout(timeout); reject(new Error(`Firefox exited (${code}): ${stderr}`)); });
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-12_000);
      const match = /WebDriver BiDi listening on (ws:\/\/127\.0\.0\.1:\d+)/.exec(stderr);
      if (match) {
        clearTimeout(timeout);
        resolve(`${match[1]}/session`);
      }
    });
  });
  socket = new WebSocket(endpoint);
  await once(socket, "open", { signal: AbortSignal.timeout(5_000) });
  let id = 0;
  function send(method, params) {
    const next = ++id;
    return new Promise((resolve, reject) => {
      function receive({ data }) {
        const response = JSON.parse(data);
        if (response.id !== next) return;
        done();
        if (response.type === "success") resolve(response.result);
        else reject(new Error(`${method}: ${response.error} ${response.message}`));
      }
      function done() {
        clearTimeout(timeout);
        socket.removeEventListener("message", receive);
      }
      const timeout = setTimeout(() => { done(); reject(new Error(`${method} timed out`)); }, 15_000);
      socket.addEventListener("message", receive);
      socket.send(JSON.stringify({ id: next, method, params }));
    });
  }
  await send("session.new", { capabilities: {} });
  const { contexts: [{ context }] } = await send("browsingContext.getTree", {});
  const evaluate = async (context, expression) => (await send("script.evaluate", {
    target: { context }, expression, awaitPromise: false,
  })).result?.value;
  const flat = (frames) => frames.flatMap((frame) => [frame, ...flat(frame.children || [])]);
  async function waitForArchive(stage) {
    const stop = Date.now() + 15_000;
    let frames;
    while (Date.now() < stop) {
      frames = flat((await send("browsingContext.getTree", { root: context })).contexts);
      for (const frame of frames.filter((frame) => /mp_\//.test(frame.url))) {
        if (await evaluate(frame.context, `document.querySelector("h1")?.textContent === "First captured page" &&
          document.documentElement.dataset.fixtureScript === "loaded" &&
          getComputedStyle(document.querySelector("main")).color === "rgb(16, 74, 103)"`).catch(() => false)) {
          assert.equal(new URL(frame.url).origin, hostOrigin);
          assert.equal(await evaluate(context, "document.querySelector('output').textContent"), "Bridge handshake complete");
          assert.equal(await evaluate(context, "document.querySelector('iframe').contentDocument === null"), true);
          return;
        }
      }
      await sleep(50);
    }
    assert.fail(`${stage}: archived page did not render (${frames.map(({ url }) => new URL(url).pathname).join(", ")}; fallback requests ${JSON.stringify(navigations)})`);
  }
  await send("browsingContext.navigate", { context, url: viewerOrigin, wait: "complete" });
  await waitForArchive("Initial navigation");
  navigations.length = 0;
  await send("browsingContext.reload", { context, wait: "complete" });
  await waitForArchive("Normal reload");
  assert.deepEqual(navigations, [], "Normal reload uses the already active replay worker");
  const before = await evaluate(context, "performance.timeOrigin");
  // Gecko supports forceGet. The HTTP assertion below proves this was not
  // silently treated as a second ordinary reload.
  await evaluate(context, "setTimeout(() => location.reload(true), 0)");
  const reloadDeadline = Date.now() + 10_000;
  let after;
  do {
    await sleep(50);
    after = await evaluate(context, "performance.timeOrigin").catch(() => undefined);
  } while ((!after || after === before) && Date.now() < reloadDeadline);
  assert.ok(after && after !== before, "Hard reload produced a new viewer document");
  await waitForArchive("Hard reload");
  assert.deepEqual(navigations, [{ hard: true, retry: false }], "The hard reload bypasses the worker once; the fallback retry reaches the worker");
  console.log("Firefox: initial replay, normal reload, and hard-reload recovery passed; archived CSS and JS ran on the separate origin.");
} finally {
  socket?.close();
  if (child.exitCode === null && child.signalCode === null) {
    child.kill();
    await once(child, "exit");
  }
  await rm(profile, { recursive: true, force: true });
  await Promise.all([viewer, host].map((server) => new Promise((done) => server.close(done))));
}
