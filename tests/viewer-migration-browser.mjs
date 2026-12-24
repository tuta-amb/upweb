import { STRINGS } from "../copy/runtime.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium, firefox } from "playwright-core";
import { SAVED_KEY } from "../viewer/auth.mjs";
import { mockOAuth } from "./oauth-fixture.mjs";

const root = "/viewer/";
const scope = `${root}replay/`;
const legacy = `${scope}sw.js`;
const historical = `${legacy}?serveIndex=1`;
const unknownVariant = `${legacy}?unexpected=1`;
const retiring = `${scope}retire.js`;
const unrelated = `${root}unrelated/sw.js`;
const otherWorker = `${scope}other.js`;
const idleWorker = "self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));";
const legacyWorker = await readFile("node_modules/replaywebpage/sw.js");
const legacyUI = await readFile("node_modules/replaywebpage/ui.js");
const fixtureToken = "viewer-migration-fixture";
const html = await readFile("dist/viewer/index.html", "utf8");
let servedLegacy = true, denyRetirement = false;
const oldDocuments = new Set(["/seed", `${scope}old-tab`]);
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  res.setHeader("Cache-Control", "no-store");
  if (pathname === `${root}old-viewer`) {
    return res.setHeader("Content-Type", "text/html").end(`<iframe src="${scope}old-tab"></iframe>`);
  }
  if (pathname === `${root}legacy-ui`) {
    // The former viewer mounted this same component with the same replay base.
    return res.setHeader("Content-Type", "text/html").end(`<!doctype html>
      <script src="${scope}ui.js"></script>
      <replay-web-page source="${root}fixture.wacz" replayBase="./replay/" sandbox noCache hideMetadataSidebar></replay-web-page>`);
  }
  if (pathname === `${scope}ui.js`) return res.setHeader("Content-Type", "text/javascript").end(legacyUI);
  if (oldDocuments.has(pathname)) return res.setHeader("Content-Type", "text/html").end("<!doctype html><title>Old replay fixture</title>");
  if (pathname === legacy && servedLegacy) return res.setHeader("Content-Type", "text/javascript").end(legacyWorker);
  if (pathname === retiring && denyRetirement) return res.writeHead(503).end();
  if (pathname === unrelated || pathname === otherWorker || pathname === `${root}controller.js`) {
    return res.setHeader("Content-Type", "text/javascript").end(idleWorker);
  }
  try {
    if (pathname === root || pathname === `${root}oauth`) {
      return res.setHeader("Content-Type", "text/html").end(html.replace("https://rwp-na.stag.lol/oauth", `${base}${root}oauth`));
    }
    if (!pathname.startsWith(root) || !/^\/viewer\/(?:[\w.-]+\/)*[\w.-]+$/.test(pathname)) return res.writeHead(404).end();
    const type = { js: "text/javascript", css: "text/css", woff2: "font/woff2" }[pathname.split(".").at(-1)];
    const body = await readFile(`dist/viewer/${pathname.slice(root.length)}`);
    res.setHeader("Content-Type", type ?? "application/octet-stream").end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((listen) => server.listen(0, "127.0.0.1", listen));
const base = `http://127.0.0.1:${server.address().port}`;

async function register(page, script, options = {}) {
  await page.evaluate(([script, options]) => navigator.serviceWorker.register(script, options).then(() => {}), [script, options]);
  await page.waitForFunction(async (script) => {
    const registrations = await navigator.serviceWorker.getRegistrations();
    return registrations.some(({ active }) => active?.state === "activated" && active.scriptURL === new URL(script, location.href).href);
  }, script);
}
const paths = (page) => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(({ scope }) => new URL(scope).pathname).sort());
const openDialog = (page) => page.getByRole("button", { name: "Sign in to Are.na", exact: true }).click();
const remember = (page) => page.getByRole("checkbox", { name: /Remember sign-in/ });
const getToken = (page) => page.evaluate(() => window.upwebAreNaSession());

try {
  for (const [name, engine, executablePath] of [["Chromium", chromium, process.env.CHROME], ["Firefox", firefox, process.env.FIREFOX]]) {
    const browser = await engine.launch({ executablePath });
    try {
      // An active historical worker controls a genuine iframe in an old viewer tab.
      let context = await browser.newContext();
      let page = await context.newPage();
      const oldTab = await context.newPage();
      servedLegacy = true;
      await page.goto(`${base}/seed`);
      await register(page, legacy);
      await register(page, unrelated);
      await page.evaluate(async (key) => {
        localStorage.setItem("untouched-preference", "keep me");
        localStorage.setItem(key, "saved-but-not-yet-safe");
        await (await caches.open("untouched-cache")).put("/cached-fixture", new Response("keep this too"));
      }, SAVED_KEY);
      await oldTab.goto(`${base}${root}old-viewer`);
      await oldTab.frames().at(-1).waitForFunction((legacy) => navigator.serviceWorker.controller?.scriptURL.endsWith(legacy), legacy);
      servedLegacy = false;

      await page.route("https://api.are.na/v3/me", (route) => route.fulfill({ json: { id: 31, username: "fixture-viewer" } }));
      await mockOAuth(page, `${base}${root}oauth`, fixtureToken);
      await page.goto(`${base}${root}`);
      await openDialog(page);
      await page.getByText(/an old replay is still open/).waitFor({ timeout: 7000 });
      assert.equal(await remember(page).count(), 0, `${name} must hide remember while old replay is open`);
      assert.equal(await getToken(page), "", `${name} must not load the saved credential yet`);
      assert.deepEqual(await paths(page), [scope, `${root}unrelated/`]);
      await oldTab.frames().at(-1).waitForFunction((retiring) => navigator.serviceWorker.controller?.scriptURL.endsWith(retiring), retiring);
      await oldTab.close();
      // Do not rely on the saved fixture to prove persistence: sign in anew after migration.
      await page.evaluate((key) => localStorage.removeItem(key), SAVED_KEY);
      await page.reload();
      await openDialog(page);
      await remember(page).waitFor({ timeout: 7000 }).catch(async (error) => { console.error(await page.locator("#remember-status").textContent(), await paths(page)); throw error; });
      assert.deepEqual(await paths(page), [`${root}unrelated/`]);
      assert.equal(await page.evaluate(() => localStorage.getItem("untouched-preference")), "keep me");
      assert.equal(await page.evaluate(async () => (await caches.match("/cached-fixture")).text()), "keep this too");
      await remember(page).check();
      await page.getByRole("button", { name: "Continue to Are.na" }).click();
      await page.getByRole("button", { name: "Are.na account: @fixture-viewer" }).waitFor();
      await page.reload();
      assert.equal(await getToken(page), fixtureToken);
      await context.close();

      // An idle registration made by the actual historical ReplayWeb.page UI
      // goes away without an extra reload, even from the OAuth callback path.
      context = await browser.newContext();
      page = await context.newPage();
      servedLegacy = true;
      await page.goto(`${base}/seed`);
      const oldUI = await context.newPage();
      await oldUI.goto(`${base}${root}legacy-ui`);
      await oldUI.waitForFunction(async (script) => {
        const reg = await navigator.serviceWorker.getRegistration(new URL(script, location.href));
        return reg?.active?.state === "activated" && reg.active.scriptURL === new URL(script, location.href).href;
      }, historical);
      await oldUI.close();
      servedLegacy = false;
      await page.goto(`${base}${root}oauth`);
      await remember(page).waitFor({ timeout: 7000 }).catch(async (error) => { console.error(await page.locator("#remember-status").textContent(), await paths(page)); throw error; });
      assert.deepEqual(await paths(page), []);
      await context.close();

      // Do not replace an unknown worker even if it uses the historical scope,
      // including a script at the historical pathname with an unrecognized query.
      context = await browser.newContext();
      page = await context.newPage();
      servedLegacy = true;
      await page.goto(`${base}/seed`);
      await register(page, unknownVariant);
      servedLegacy = false;
      await page.goto(`${base}${root}`);
      await openDialog(page);
      await page.getByText(/An unrecognized service worker is blocking/).waitFor();
      assert.equal(await getToken(page), "");
      assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations())[0].active.scriptURL), `${base}${unknownVariant}`);
      await context.close();

      // An unknown worker with a different pathname is also left alone.
      context = await browser.newContext();
      page = await context.newPage();
      await page.goto(`${base}/seed`);
      await register(page, otherWorker);
      await page.goto(`${base}${root}`);
      await openDialog(page);
      await page.getByText(/An unrecognized service worker is blocking/).waitFor();
      assert.equal(await getToken(page), "");
      assert.equal(await page.evaluate(async () => new URL((await navigator.serviceWorker.getRegistrations())[0].active.scriptURL).pathname), otherWorker);
      await context.close();

      // A failed migration leaves the historical registration in place and remains tab-only.
      context = await browser.newContext();
      page = await context.newPage();
      servedLegacy = true;
      await page.goto(`${base}/seed`);
      await register(page, legacy);
      denyRetirement = true;
      await page.goto(`${base}${root}`);
      await openDialog(page);
      await page.getByText(STRINGS.viewer.signIn.migration.couldNotRetireTheOldReplayWorker).waitFor();
      assert.equal(await getToken(page), "");
      assert.deepEqual(await paths(page), [scope]);
      denyRetirement = false;
      await context.close();

      // Any worker controlling the viewer itself blocks remembered sign-in.
      context = await browser.newContext();
      page = await context.newPage();
      await page.goto(`${base}/seed`);
      await register(page, `${root}controller.js`);
      await page.goto(`${base}${root}`);
      await openDialog(page);
      await page.getByText(/A service worker still controls this viewer/).waitFor();
      assert.equal(await getToken(page), "");
      assert.deepEqual(await paths(page), [root]);
      await context.close();
      console.log(`${name}: retired the historical replay worker, preserved other data/registrations, and verified OAuth persistence, live-client blocking, and fail-closed cases.`);
    } finally { await browser.close(); }
  }
} finally {
  await new Promise((done) => server.close(done));
}
