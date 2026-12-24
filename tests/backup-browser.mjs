import { STRINGS } from "../copy/runtime.mjs";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { REPLAY } from "../src/upweb/arena.mjs";
import { BACKUP_KEY } from "../src/upweb/backup.mjs";
import { EXT_SESSION, SITE_SESSION } from "../viewer/remembered.mjs";
import { credentialID } from "../src/upweb/credential.mjs";
import { SAVED_KEY, TX_KEY } from "../viewer/auth.mjs";
import { mockOAuth } from "./oauth-fixture.mjs";

const profile = await mkdtemp(`${tmpdir()}/upweb-reinstall-`);
const extension = resolve("dist/ext");
const files = resolve(process.env.UPWEB_OUTPUT || `${profile}/artifacts`);
await mkdir(files, { recursive: true });
// A real loopback HTTPS fixture is necessary: extension-created background
// tabs may navigate before Playwright attaches page interception to them.
const hostname = new URL(REPLAY).hostname;
const key = resolve(profile, "test-key.pem");
const cert = resolve(profile, "test-cert.pem");
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    `/CN=${hostname}`,
    "-keyout",
    key,
    "-out",
    cert,
  ],
  { stdio: "pipe" },
);
const publicKey = execFileSync("openssl", [
  "x509",
  "-in",
  cert,
  "-pubkey",
  "-noout",
]);
const spki = createHash("sha256")
  .update(
    execFileSync("openssl", ["pkey", "-pubin", "-outform", "DER"], {
      input: publicKey,
    }),
  )
  .digest("base64");
let viewerLoads = 0;
let viewerOffline = false;
let serveOAuthViewer = false;
let allowRemember = true;
const server = createServer(
  { key: await readFile(key), cert: await readFile(cert) },
  async (req, res) => {
    if (req.url === "/") viewerLoads++;
    if (viewerOffline) return req.socket.destroy();
    if (req.url === "/auth-storage-check")
      return res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end("<title>Storage inspection</title>");
    if (serveOAuthViewer) {
      const path = new URL(req.url, REPLAY).pathname;
      const asset = ["/", "/oauth"].includes(path) ? "index.html" : path.slice(1);
      if (!/^(index\.html|app\.js|chunks\/[a-z0-9-]+\.js|viewer\.css|upweb\.css|isolated-replay\/ui\.js|fonts\/[\w.-]+\.woff2)$/.test(asset))
        return res.writeHead(404).end();
      let body = await readFile(resolve("dist/viewer", asset));
      if (asset === "index.html" && !allowRemember)
        body = body.toString().replace('name="upweb-remember-token" content="enabled"', 'name="upweb-remember-token" content="disabled"');
      const mime = { html: "text/html", js: "text/javascript", css: "text/css", woff2: "font/woff2" };
      return res.writeHead(200, { "content-type": mime[asset.split(".").at(-1)], "cache-control": "no-store" }).end(body);
    }
    res.writeHead(200, {
      "content-type": "text/html",
      "cache-control": "no-store",
    });
    res.end("<title>Viewer fixture</title>");
  },
);
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
let ctx;
try {
  ctx = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME || chromium.executablePath(),
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      "--enable-unsafe-extension-debugging",
      "--no-sandbox",
      "--no-proxy-server",
      `--ignore-certificate-errors-spki-list=${spki}`,
      `--host-resolver-rules=MAP ${hostname} 127.0.0.1:${
        server.address().port
      }`,
    ],
  });
  const siteURL = "https://capture.example.test/";
  await ctx.route(siteURL, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<title>Backup fixture</title>",
    }),
  );
  const site = ctx.pages()[0];
  await site.goto(siteURL);
  const cdp = await ctx.browser().newBrowserCDPSession();
  const install = async () => {
    const ready = ctx.waitForEvent("serviceworker", { timeout: 15000 });
    void ready.catch(() => {});
    const { id } = await cdp.send("Extensions.loadUnpacked", {
      path: extension,
    });
    const worker = await ready;
    assert.equal(new URL(worker.url()).host, id);
    return { id, worker };
  };
  const controls = async ({ id, worker }) => {
    const tabId = await worker.evaluate(
      async (url) => (await chrome.tabs.query({ url }))[0].id,
      siteURL,
    );
    const control = await ctx.newPage({});
    await control.setViewportSize({ width: 470, height: 730 });
    await control.goto(
      `chrome-extension://${id}/upweb-control.html?tab=${tabId}`,
    );
    await control.getByRole("button", { name: "Capture cover" }).waitFor();
    await control.getByText("Capture settings", { exact: true }).click();
    return control;
  };
  const first = await install();
  const control = await controls(first);
  assert.equal(
    viewerLoads,
    0,
    "fresh install does not open the viewer without consent",
  );
  const seed = {
    upwebCap: 110_000_000,
    upwebStyles: false,
    upwebSilent: false,
    upwebOwnedChannels: true,
  };
  await first.worker.evaluate(
    async (prefs) =>
      chrome.storage.local.set({
        ...prefs,
        upwebToken: "fixture-not-a-real-secret",
        upwebChannel: "_-bs",
      }),
    seed,
  );
  await control.getByRole("button", { name: "Enable settings backup" }).click();
  await control
    .getByText("Settings backup is on.", { exact: true })
    .waitFor({ timeout: 10000 })
    .catch(async (err) => {
      console.error(
        await control.locator("#state").textContent(),
        await control.locator("#backupState").textContent(),
        viewerLoads,
        await first.worker.evaluate(() => chrome.tabs.query({})),
      );
      throw err;
    });
  assert.ok(viewerLoads > 0, "enabling backup can use a background viewer tab");
  assert.equal(ctx.pages().length, 2, "the temporary viewer tab is closed");
  await control.screenshot({ path: resolve(files, "settings-backup.png") });
  const viewer = await ctx.newPage();
  await viewer.goto(REPLAY);
  const readBackup = () =>
    viewer.evaluate((key) => JSON.parse(localStorage.getItem(key)), BACKUP_KEY);
  assert.deepEqual(
    await readBackup(),
    seed,
    "only opted-in saved values enter the viewer backup",
  );
  await first.worker.evaluate(() =>
    chrome.storage.local.set({ upwebCap: 125_000_000 }),
  );
  await viewer.waitForFunction(
    (key) => JSON.parse(localStorage.getItem(key)).upwebCap === 125_000_000,
    BACKUP_KEY,
  );
  seed.upwebCap = 125_000_000;
  await control.close();
  await cdp.send("Extensions.uninstall", { id: first.id });
  assert.deepEqual(
    await readBackup(),
    seed,
    "site data survives actual uninstall",
  );
  const second = await install();
  const after = await controls(second);
  const exported = await second.worker.evaluate(() =>
    chrome.storage.local.get(null),
  );
  for (const [key, value] of Object.entries(seed))
    assert.equal(exported[key], value, key);
  assert.equal(exported.upwebToken, undefined);
  assert.equal(exported.upwebChannel, undefined);
  assert.equal(
    await after.getByLabel(STRINGS.extension.capture.sizeLimitLabel).inputValue(),
    "125",
  );
  // A viewer page can write garbage or fake sensitive fields, but they are never imported.
  await viewer.evaluate(
    ([key, prefs]) => localStorage.setItem(key, JSON.stringify(prefs)),
    [
      BACKUP_KEY,
      {
        ...seed,
        upwebChannel: "manual-restore",
        upwebToken: "injected",
        upwebCap: -1,
      },
    ],
  );
  await viewer.close();
  await after.getByRole("button", { name: "Restore settings" }).click();
  await after.getByText("Settings restored.", { exact: true }).waitFor();
  const manual = await second.worker.evaluate(() =>
    chrome.storage.local.get(null),
  );
  assert.equal(manual.upwebChannel, undefined);
  assert.equal(manual.upwebCap, 125_000_000);
  assert.equal(manual.upwebToken, undefined);
  viewerOffline = true;
  await second.worker.evaluate(() =>
    chrome.storage.local.set({ upwebCap: 135_000_000 }),
  );
  await after
    .getByText(STRINGS.extension.capture.backup.isOutOfDateUpdateIt, {
      exact: true,
    })
    .waitFor({ timeout: 12000 });
  assert.equal(
    (await second.worker.evaluate(() => chrome.storage.local.get("upwebCap")))
      .upwebCap,
    135_000_000,
  );
  viewerOffline = false;
  await after.getByRole("button", { name: "Update settings backup" }).click();
  await after
    .getByText("Settings backup is on.", { exact: true })
    .waitFor({ timeout: 10000 })
    .catch(async (err) => {
      console.error(
        await after.locator("#state").textContent(),
        await after.locator("#backupState").textContent(),
        viewerLoads,
        await second.worker.evaluate(() => chrome.tabs.query({})),
      );
      throw err;
    });
  await after.getByRole("button", { name: "Stop and delete backup" }).click();
  await after
    .getByText("Settings backup deleted.", { exact: true })
    .waitFor({ timeout: 12000 })
    .catch(async (err) => {
      console.error(
        await after.locator("body").innerText(),
        ctx.pages().map((p) => p.url()),
      );
      throw err;
    });
  const check = await ctx.newPage();
  await check.goto(REPLAY);
  assert.equal(
    await check.evaluate((key) => localStorage.getItem(key), BACKUP_KEY),
    null,
  );
  console.log(
    "backup: fresh offline path, explicit backup, sync, real uninstall/reinstall, restore, and deletion passed",
  );
  serveOAuthViewer = true;
  const oauthToken = "fixture-upload-oauth-token";
  let activeToken = oauthToken;
  let rejectInViewer = false;
  const mockProfile = (context) => context.route("https://api.are.na/v3/me", async (route) => {
    const bearer = (await route.request().allHeaders()).authorization;
    assert.equal(bearer, `Bearer ${activeToken}`);
    if (rejectInViewer) return route.fulfill({ status: 401 });
    return route.fulfill({ json: { id: 31, username: "fixture-backup" } });
  });
  await mockOAuth(ctx, `${REPLAY}oauth`, oauthToken);
  await mockProfile(ctx);
  const mirrored = (worker) => worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key], EXT_SESSION);
  const siteRecord = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), SITE_SESSION);
  const awaitMirror = async (worker, expected) => {
    for (let i = 0; i < 60; i++) {
      if ((await mirrored(worker))?.token === expected) return;
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal((await mirrored(worker))?.token, expected);
  };
  const extensionAuth = (page, action) => page.evaluate(
    (upwebAuth) => chrome.runtime.sendMessage({ upwebAuth }), action,
  );
  const getToken = async (control, action = "read") => (await extensionAuth(control, action)).token;
  await check.reload();
  await check.getByRole("button", { name: "Sign in to Are.na" }).click();
  await check.getByRole("button", { name: "Continue to Are.na" }).click();
  await check.getByRole("button", { name: "Are.na account: @fixture-backup" }).waitFor();
  assert.equal(await getToken(after), oauthToken, "viewer sign-in is picked up by the extension");
  assert.deepEqual(await check.evaluate(([saved, tx]) => [localStorage.getItem(saved), sessionStorage.getItem(tx)], [SAVED_KEY, TX_KEY]), [null, null]);
  assert.equal((await siteRecord(check)).kind, "clear", "unchecked sign-in stores no bearer");
  await awaitMirror(second.worker, undefined);
  await check.reload();
  await check.getByRole("button", { name: "Sign in to Are.na" }).waitFor();
  assert.equal(await getToken(after), undefined, "unchecked sign-in ends on tab reload");
  await check.close();
  await site.evaluate(() => { window.upwebAreNaSession = () => Promise.resolve("untrusted-fixture"); });
  assert.equal(await getToken(after), undefined, "the extension does not consult other origins");

  await after.locator("#results").evaluate((el) => {
    el.hidden = false;
    window.dispatchEvent(new Event("focus"));
  });
  const signIn = after.getByRole("button", { name: "Sign in to Are.na" });
  await signIn.waitFor();
  const opened = ctx.waitForEvent("page");
  await signIn.click();
  const fromExtension = await opened;
  await fromExtension.getByRole("checkbox", { name: /Remember sign-in/ }).check();
  await fromExtension.getByRole("button", { name: "Continue to Are.na" }).click();
  await fromExtension.getByRole("button", { name: "Are.na account: @fixture-backup" }).waitFor();
  await awaitMirror(second.worker, oauthToken);
  assert.equal((await siteRecord(fromExtension)).token, oauthToken);
  const otherViewer = await ctx.newPage();
  await otherViewer.goto(REPLAY);
  await otherViewer.getByRole("button", { name: "Are.na account: @fixture-backup" }).waitFor();
  assert.equal(await getToken(after), oauthToken, "extension-started sign-in is shared with the viewer");
  await otherViewer.close();
  await fromExtension.close();
  await after.close();
  await cdp.send("Extensions.uninstall", { id: second.id });

  const third = await install();
  const reinstalled = await controls(third);
  assert.equal(await getToken(reinstalled, "read-saved"), oauthToken, "remembered sign-in works after a literal reinstall with no viewer tab open");
  assert.equal((await mirrored(third.worker))?.token, oauthToken, "the reinstall recopies the opted-in credential");
  for (const area of ["sync", "session"]) {
    const prefs = await third.worker.evaluate((kind) => chrome.storage[kind].get(null), area);
    assert.equal(JSON.stringify(prefs).includes(oauthToken), false);
  }
  const firstCopy = await ctx.newPage();
  await firstCopy.goto(`${REPLAY}auth-storage-check`);
  assert.equal((await siteRecord(firstCopy)).token, oauthToken);
  await firstCopy.evaluate((key) => localStorage.removeItem(key), SITE_SESSION);
  allowRemember = false;
  assert.equal(await getToken(reinstalled, "read-saved"), undefined, "extension copy cannot bypass the viewer gate");
  assert.equal(await siteRecord(firstCopy), null);
  allowRemember = true;
  assert.equal(await getToken(reinstalled, "read-saved"), oauthToken, "site is restored once the isolation gate is available");
  assert.equal((await siteRecord(firstCopy)).token, oauthToken);
  await firstCopy.close();
  const signOut = await ctx.newPage();
  await signOut.goto(REPLAY);
  await signOut.getByRole("button", { name: "Are.na account: @fixture-backup" }).click();
  await signOut.getByRole("button", { name: "Sign out" }).click();
  await signOut.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(await getToken(reinstalled), undefined, "viewer sign-out clears extension access");
  assert.equal(await getToken(reinstalled, "read-saved"), undefined);
  assert.equal((await siteRecord(signOut)).kind, "clear");
  assert.equal((await mirrored(third.worker)).kind, "clear");
  await signOut.evaluate((key) => localStorage.removeItem(key), SITE_SESSION);
  assert.equal(await getToken(reinstalled, "read-saved"), undefined, "site clearing does not undo sign-out");
  await signOut.getByRole("button", { name: "Sign in to Are.na" }).click();
  await signOut.getByRole("checkbox", { name: /Remember sign-in/ }).check();
  await signOut.getByRole("button", { name: "Continue to Are.na" }).click();
  await signOut.getByRole("button", { name: "Are.na account: @fixture-backup" }).waitFor();
  // Switch accounts, then deliver a delayed 401 for the actual old bearer.
  activeToken = "fixture-replacement-account-token";
  await mockOAuth(ctx, `${REPLAY}oauth`, activeToken);
  await signOut.getByRole("button", { name: "Are.na account: @fixture-backup" }).click();
  await signOut.getByRole("checkbox", { name: /Remember sign-in/ }).check();
  await signOut.getByRole("button", { name: "Continue to Are.na" }).click();
  await awaitMirror(third.worker, activeToken);
  await reinstalled.evaluate(async (credential) => chrome.runtime.sendMessage({ upwebAuth: "rejected", credential }),
    await credentialID(oauthToken));
  assert.equal(await getToken(reinstalled), activeToken, "a delayed 401 does not clear a newer sign-in");
  await reinstalled.locator("#results").evaluate((el) => { el.hidden = false; });
  await reinstalled.evaluate(() => {
    const original = window.fetch.bind(window);
    window.fetch = (url, options) => new URL(url).origin === "https://api.are.na"
      ? Promise.resolve(new Response(null, { status: 401 })) : original(url, options);
  });
  await reinstalled.getByRole("combobox", { name: "Destination channel" }).fill("fixture-channel");
  await reinstalled.getByRole("button", { name: "Review destination" }).click();
  await reinstalled.getByText(/Are.na rejected this sign-in/).waitFor();
  await signOut.getByText(/Are.na rejected this sign-in/).waitFor();
  assert.equal(await getToken(reinstalled), undefined, "a revoked grant clears both sides");
  await signOut.close();
  assert.equal(await getToken(reinstalled, "read-saved"), undefined);
  assert.equal((await mirrored(third.worker))?.token, undefined);

  // Test a 401 raised by the viewer separately using a fresh OAuth fixture.
  activeToken = "fixture-viewer-rejected-token";
  await mockOAuth(ctx, `${REPLAY}oauth`, activeToken);
  const fresh = await ctx.newPage();
  await fresh.goto(REPLAY);
  await fresh.getByRole("button", { name: "Sign in to Are.na" }).click();
  await fresh.getByRole("checkbox", { name: /Remember sign-in/ }).check();
  await fresh.getByRole("button", { name: "Continue to Are.na" }).click();
  await fresh.getByRole("button", { name: "Are.na account: @fixture-backup" }).waitFor();
  await awaitMirror(third.worker, activeToken);
  rejectInViewer = true;
  await fresh.reload();
  await fresh.getByText(/Are.na rejected this sign-in/).waitFor();
  await awaitMirror(third.worker, undefined);
  assert.equal((await siteRecord(fresh)).kind, "clear");
  assert.equal(await getToken(reinstalled, "read-saved"), undefined);
  rejectInViewer = false;

  console.log("oauth: origin pinning, both sign-in directions, tab-only reload, real reinstall, sign-out, and rejected grant passed");
} finally {
  await ctx?.close();
  await new Promise((closed) => server.close(closed));
  await rm(profile, { recursive: true, force: true });
}
