import { STRINGS, formatCopy } from "../copy/runtime.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { createServer as createTLSServer } from "node:https";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";
import { REPLAY } from "../src/upweb/arena.mjs";
import { EXT_SESSION, SITE_SESSION } from "../viewer/remembered.mjs";
import { mockOAuth } from "./oauth-fixture.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const countColor = (page, png, rgb) =>
  page.evaluate(
    async ({ base64, rgb: [r, g, b] }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const context = new OffscreenCanvas(image.width, image.height).getContext(
        "2d",
      );
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === r && data[i + 1] === g && data[i + 2] === b) count++;
      }
      return count;
    },
    { base64: png.toString("base64"), rgb },
  );
const countMagenta = (page, png) => countColor(page, png, [255, 0, 255]);
const countTopMarker = (page, png) => countColor(page, png, [0, 255, 0]);
const recordingPayload = randomBytes(2_000_000);
const server = createServer(({ url }, res) => {
  if (url === "/fixture-large.bin")
    return res.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store" }).end(recordingPayload);
  if (url === "/replay-test.css")
    return res.writeHead(200, { "content-type": "text/css" }).end("main { color: rgb(16, 74, 103); }");
  if (url === "/replay-test.js")
    return res.writeHead(200, { "content-type": "text/javascript" }).end('document.documentElement.dataset.fixtureScript = "loaded";');
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(
    url === "/second"
      ? "<title>Second page</title><h1>Second captured page</h1>"
      : `<!doctype html><title>Readable fixture</title><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/replay-test.css"><script defer src="/replay-test.js"></script><main><h1>First captured page</h1><p>Archive me, including links and page styles.</p><a href="/second">Second page</a></main>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const root = await mkdtemp(`${tmpdir()}/upweb-`);
// Route the real presigned-storage URL to a local HTTPS fixture. The fixture
// never forwards requests or stores a real token or capture.
const tlsKey = resolve(root, "tls.key");
const tlsCert = resolve(root, "tls.crt");
execFileSync("openssl", [
  "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
  "-subj", "/CN=s3.amazonaws.com", "-keyout", tlsKey, "-out", tlsCert,
], { stdio: "ignore" });
const storedAssets = [];
const redirected = [];
const viewerHost = new URL(REPLAY).hostname;
let viewerLoads = 0;
const oauthToken = "fixture-upload-oauth-token";
let storageMode = "redirect";
let releaseStorage;
const store = createTLSServer({ key: await readFile(tlsKey), cert: await readFile(tlsCert) }, async (req, res) => {
  if (req.headers.host === viewerHost) {
    const path = new URL(req.url, REPLAY).pathname;
    if (path === "/") viewerLoads++;
    const asset = ["/", "/oauth"].includes(path) ? "index.html" : path.slice(1);
    const mime = { html: "text/html", js: "text/javascript", css: "text/css", woff2: "font/woff2" };
    if (!/^(index\.html|app\.js|chunks\/[a-z0-9-]+\.js|viewer\.css|upweb\.css|isolated-replay\/ui\.js|fonts\/[\w.-]+\.woff2)$/.test(asset))
      return res.writeHead(404).end();
    try {
      const body = await readFile(resolve("dist/viewer", asset));
      return res.writeHead(200, { "content-type": mime[asset.split(".").at(-1)], "cache-control": "no-store" }).end(body);
    } catch {
      return res.writeHead(404).end();
    }
  }
  // Authentication is routed by Playwright for viewer tabs. Intercept any
  // missed API calls here too so the fixture cannot make a live write.
  if (req.headers.host !== "s3.amazonaws.com") return res.writeHead(404).end();
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "PUT",
      "Access-Control-Allow-Headers": "content-type",
    }).end();
    return;
  }
  if (req.url === "/redirected") redirected.push(req.method);
  const path = new URL(req.url, "https://fixture.invalid").pathname;
  if (req.method !== "PUT" || !path.startsWith("/arena_images-temp/uploads/fixture-")) {
    res.writeHead(404).end();
    return;
  }
  const mode = storageMode;
  const digest = createHash("sha256");
  req.on("data", (chunk) => digest.update(chunk));
  req.on("end", () => {
    const response = () => res.writeHead(200, { "Access-Control-Allow-Origin": "*" }).end();
    if (mode === "redirect") {
      res.writeHead(307, { Location: "/redirected", "Access-Control-Allow-Origin": "*" }).end();
      return;
    }
    storedAssets.push({
      sha256: digest.digest("hex"),
      type: req.headers["content-type"],
      auth: req.headers.authorization,
      cookie: req.headers.cookie,
    });
    if (path.endsWith("fixture-0"))
      releaseStorage = mode === "fail-pdf-response"
        ? () => res.writeHead(503, { "Access-Control-Allow-Origin": "*" }).end()
        : response;
    else response();
  });
});
await new Promise((resolve) => store.listen(0, "127.0.0.1", resolve));
const extension = resolve("dist/ext");
const files = resolve(process.env.UPWEB_OUTPUT || `${root}/artifacts`);
await mkdir(files, { recursive: true });
const ctx = await chromium.launchPersistentContext(root, {
  executablePath: process.env.CHROME || chromium.executablePath(),
  headless: true,
  ignoreDefaultArgs: ["--hide-scrollbars"],
  args: [
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    "--no-sandbox",
    "--ignore-certificate-errors",
    "--no-proxy-server",
    `--host-resolver-rules=${["s3.amazonaws.com", viewerHost, "api.are.na", "www.are.na"].map((host) => `MAP ${host} 127.0.0.1:${store.address().port}`).join(", ")}`,
  ],
  acceptDownloads: true,
});
try {
  await mockOAuth(ctx, `${REPLAY}oauth`, oauthToken);
  await ctx.route("https://api.are.na/v3/me", async (route) => {
    assert.equal((await route.request().allHeaders()).authorization, `Bearer ${oauthToken}`);
    return route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      json: { id: 12, username: "fixture-upload" },
    });
  });
  const worker =
    ctx.serviceWorkers()[0] ??
    (await ctx.waitForEvent("serviceworker", { timeout: 15000 }));
  worker.on("console", (msg) => {
    if (msg.type() === "error") console.error("worker:", msg.text());
  });
  const origin = `chrome-extension://${new URL(worker.url()).host}`;
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  assert.equal(manifest.name, "rwp-na");
  assert.equal(manifest.action.default_title, "rwp-na");
  for (const size of [16, 32, 48, 128]) {
    const icon = await readFile(resolve(extension, manifest.icons[size]));
    assert.equal(icon.readUInt32BE(16), size);
    assert.equal(icon.readUInt32BE(20), size);
    if (size <= 32) {
      assert.equal(manifest.action.default_icon[size], manifest.icons[size]);
    }
  }
  const launcher = await ctx.newPage();
  await launcher.goto(`${origin}/${manifest.action.default_popup}`);
  assert.equal(await launcher.title(), "rwp-na");
  const launcherIcon = launcher.locator("header img");
  await launcherIcon.waitFor();
  assert.ok(
    await launcherIcon.evaluate((img) => img.complete && img.naturalWidth > 0),
  );
  await launcher.close();
  const site = ctx.pages()[0];
  const fixture = `http://127.0.0.1:${server.address().port}`;
  await site.goto(fixture);
  const tab = await worker.evaluate(
    async (url) =>
      (await chrome.tabs.query({})).find((tab) => tab.url === url).id,
    `${fixture}/`,
  );
  const control = await ctx.newPage();
  await control.setViewportSize({ width: 470, height: 730 });
  control.on("pageerror", (error) => console.error("extension:", error));
  await control.goto(`${origin}/upweb-control.html?tab=${tab}`);
  await control
    .getByRole("heading", { name: "Readable fixture" })
    .waitFor({ timeout: 8000 });
  const settings = control.getByText("Capture settings", { exact: true });
  await settings.click();
  assert.equal(
    await control.getByLabel(STRINGS.extension.capture.sizeLimitLabel).inputValue(),
    "250",
  );
  await settings.click();
  await site.evaluate(() => {
    const style = document.createElement("style");
    style.id = "test-scrollbars";
    style.textContent = `
      html { scroll-behavior: smooth; }
      body { min-height: 3200px; }
      #test-top-marker { position: absolute; top: 0; left: 0;
        width: 100px; height: 96px; background: #0f0; }
      *::-webkit-scrollbar { width: 24px; height: 24px; }
      *::-webkit-scrollbar-track, *::-webkit-scrollbar-thumb { background: #f0f; }
      #test-scroller { position: fixed; top: 12px; right: 12px; width: 240px;
        height: 180px; overflow: scroll; background: #e0e0e0; }
      #test-scroller div { padding: 12px; width: 360px; height: 320px; }
    `;
    const topMarker = document.createElement("div");
    topMarker.id = "test-top-marker";
    const panel = document.createElement("div");
    panel.id = "test-scroller";
    const content = document.createElement("div");
    content.textContent = "Scrollable fixture panel";
    panel.append(content);
    document.head.append(style);
    document.body.append(topMarker, panel);
    window.scrollTo({ top: 900, behavior: "instant" });
  });
  assert.equal(await site.evaluate(() => window.scrollY), 900);
  const before = await site.screenshot({
    path: resolve(files, "cover-before.png"),
  });
  assert.ok(
    (await countMagenta(control, before)) > 1000,
    "Fixture scrollbars must be visible",
  );
  assert.equal(await countTopMarker(control, before), 0);
  await control.getByRole("button", { name: "Capture cover" }).click();
  await control
    .getByRole("button", { name: STRINGS.extension.capture.print.confirmButton })
    .waitFor({ timeout: 10000 });
  const png = Buffer.from(
    await control.evaluate(async () =>
      Array.from(
        new Uint8Array(
          await (
            await fetch(document.querySelector("#coverPreview").href)
          ).arrayBuffer(),
        ),
      ),
    ),
  );
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 1200);
  assert.equal(
    await countTopMarker(control, png),
    9600,
    "Cover must show the full top-of-page marker even if the page was scrolled",
  );
  assert.equal(
    await site.evaluate(() => window.scrollY),
    900,
    "Original scroll position must return after the cover",
  );
  assert.equal(
    await countMagenta(control, png),
    0,
    "Cover must hide fixture scrollbars",
  );
  assert.ok(
    (await countMagenta(control, await site.screenshot())) > 1000,
    "Scrollbars must return after the cover",
  );
  await site.evaluate(() => {
    document.querySelector("#test-scrollbars").remove();
    document.querySelector("#test-top-marker").remove();
    document.querySelector("#test-scroller").remove();
  });
  await writeFile(resolve(files, "cover.png"), png);
  await control.getByLabel(STRINGS.extension.capture.print.readabilityToggle).uncheck();
  await control.getByText(STRINGS.extension.capture.automaticTweaksAreOff).waitFor();
  await site.evaluate(
    () =>
      (document.querySelector("h1").textContent = "Manual changes are printed"),
  );
  await control.screenshot({ path: resolve(files, "capture-ui.png") });
  await control
    .getByRole("button", { name: STRINGS.extension.capture.print.confirmButton })
    .click();
  await control
    .getByText(STRINGS.extension.capture.record.ingIsOnCaptureThePagesAnd, { exact: false })
    .waitFor({ timeout: 15000 });
  await site.getByRole("heading", { name: "First captured page" }).waitFor();
  await site.evaluate(async () => (await (await fetch("/fixture-large.bin")).arrayBuffer()).byteLength);
  await site.getByRole("link", { name: "Second page" }).click();
  await site.getByRole("heading", { name: "Second captured page" }).waitFor();
  await control.getByText(/0 pending request/).waitFor({ timeout: 10000 });
  await control
    .getByRole("button", { name: "Stop recording and pack PDF" })
    .click();
  await control
    .getByText("Ready to save locally or upload to Are.na.")
    .waitFor({ timeout: 25000 });
  const uploadPanel = control.locator("#publish");
  assert.equal(await uploadPanel.evaluate((panel) => panel.open), true);
  const signIn = control.getByRole("button", { name: "Sign in to Are.na" });
  const signedIn = control.getByText("Signed in to Are.na.", { exact: true });
  await signIn.waitFor();
  await control.getByText("Not signed in.", { exact: true }).waitFor();
  assert.equal(
    await control
      .getByRole("button", { name: "Review destination" })
      .isVisible(),
    true,
  );
  await control.screenshot({
    path: resolve(files, "save-ui.png"),
    fullPage: true,
  });
  const loginTab = ctx.waitForEvent("page");
  await signIn.click();
  const viewer = await loginTab;
  const viewerAccount = viewer.getByRole("button", { name: "Are.na account: @fixture-upload" });
  const continueOAuth = viewer.getByRole("button", { name: "Continue to Are.na" });
  const remember = viewer.getByRole("checkbox", { name: /Remember sign-in/ });
  const focusControl = async () => {
    await control.bringToFront();
    await control.evaluate(() => window.dispatchEvent(new Event("focus")));
  };
  await continueOAuth.waitFor();
  assert.equal(await remember.isChecked(), false);
  await continueOAuth.click();
  await viewerAccount.waitFor();
  await focusControl();
  await signedIn.waitFor();
  assert.equal(await signIn.isVisible(), false);

  const fixtureUser = { type: "User", id: 12, name: "Fixture user" };
  const publicChannel = {
    type: "Channel",
    id: 81,
    slug: "public-archive",
    title: "Public archive",
    state: "available",
    visibility: "public",
    owner: { type: "User", id: 13, name: "Fixture collaborator" },
  };
  const ownChannel = {
    ...publicChannel,
    id: 80,
    slug: "_-bs",
    title: "Private archive",
    visibility: "private",
    owner: fixtureUser,
  };
  // Playwright routing does not see cross-origin fetches from extension pages.
  await control.evaluate(
    ({ fixtureUser, publicChannel, ownChannel, oauthToken }) => {
      const originalFetch = window.fetch.bind(window);
      window.testArenaCalls = [];
      window.fetch = (input, init) => {
        const url = new URL(String(input), location.href);
        if (url.origin !== "https://api.are.na")
          return originalFetch(input, init);
        const { pathname, searchParams } = url;
        window.testArenaCalls.push({
          method: init.method,
          hasAuth: init.headers.Authorization === `Bearer ${oauthToken}`,
          pathname,
          query: searchParams.get("query"),
        });
        if (init.method !== "GET")
          throw new Error("Unexpected write in fixture");
        const data = {
          "/v3/search": { data: [publicChannel, ownChannel] },
          "/v3/me": fixtureUser,
          "/v3/users/12/contents": { data: [ownChannel] },
          "/v3/channels/_-bs": ownChannel,
        }[pathname];
        if (!data) throw new Error("Unexpected fixture endpoint");
        return Promise.resolve(Response.json(data));
      };
    },
    { fixtureUser, publicChannel, ownChannel, oauthToken },
  );
  const picker = control.getByRole("combobox", { name: "Destination channel" });
  await picker.fill("arc");
  await picker.fill("ar");
  await picker.fill("arch");
  await picker.fill("archive");
  const options = control.getByRole("option");
  const ownedOnly = control.getByRole("checkbox", { name: "Only my channels" });
  assert.equal(await ownedOnly.isChecked(), false);
  await options.nth(1).waitFor();
  const lookups = await control.evaluate(() => window.testArenaCalls);
  assert.deepEqual(
    lookups
      .filter(({ pathname }) => pathname === "/v3/search")
      .map((call) => call.query),
    ["archive"],
    "Rapid edits should send one search",
  );
  assert.match(await options.first().innerText(), /Private archive.*Yours/s);
  assert.match(await options.nth(1).innerText(), /Public archive/);
  await control.screenshot({
    path: resolve(files, "channel-suggestions.png"),
    fullPage: true,
  });
  await ownedOnly.check();
  await options.first().waitFor();
  assert.equal(await options.count(), 1);
  assert.match(await options.first().innerText(), /Private archive.*Yours/s);
  assert.equal(await picker.inputValue(), "archive");
  assert.equal(
    await control.evaluate(
      () =>
        window.testArenaCalls.filter(
          ({ pathname }) => pathname === "/v3/search",
        ).length,
    ),
    1,
  );
  await control.screenshot({
    path: resolve(files, "channel-owned-only.png"),
    fullPage: true,
  });
  const reopened = await ctx.newPage();
  await reopened.goto(control.url());
  await reopened.locator("#cover").waitFor();
  assert.equal(await reopened.locator("#ownedChannels").isChecked(), true);
  assert.equal(await reopened.locator("#token").count(), 0);
  await reopened.close();
  await focusControl();
  await ownedOnly.uncheck();
  await options.nth(1).waitFor();
  await picker.focus();
  await options.nth(1).waitFor();
  await picker.press("ArrowDown");
  await picker.press("Enter");
  assert.equal(await picker.inputValue(), "_-bs");
  assert.equal(await options.count(), 0);
  await picker.fill("");
  await picker.pressSequentially("_-bs");
  assert.equal(await picker.inputValue(), "_-bs");
  await control.getByRole("button", { name: "Review destination" }).click();
  await control.getByText(formatCopy(STRINGS.extension.capture.upload.confirmAudience, { destination: "Private archive (private)" })).waitFor();
  const calls = await control.evaluate(() => window.testArenaCalls);
  assert.equal(calls.at(-1).pathname, "/v3/channels/_-bs");
  assert.ok(calls.every(({ method, hasAuth }) => method === "GET" && hasAuth));

  const start = +(await control.locator("#bytes").textContent())
    .match(/byte ([\d,]+)/)[1]
    .replaceAll(",", "");
  for (const [kind, path] of [
    ["PDF", "embedded.pdf"],
    ["WACZ", "archive.wacz"],
  ]) {
    const event = control.waitForEvent("download");
    await control.getByRole("button", { name: kind === "PDF" ? STRINGS.extension.capture.save.pdfButton : STRINGS.extension.capture.save.waczButton }).click();
    await (await event).saveAs(resolve(files, path));
  }
  const pdf = await readFile(resolve(files, "embedded.pdf"));
  const wacz = await readFile(resolve(files, "archive.wacz"));
  assert.equal(hash(pdf.subarray(start, start + wacz.length)), hash(wacz));
  assert.ok(png.length / (pdf.length + png.length) < 0.05, "The cover alone must contribute under 5% of the old aggregate bar");
  const listCaptures = () =>
    control.evaluate(
      async () => (await (await fetch("/w/api/coll-index")).json()).colls,
    );
  const [capture] = await listCaptures();
  assert.ok(capture?.id, "Local save must keep the recording in upweb");
  const unrelated = await control.evaluate(async () =>
    (
      await fetch("/w/api/c/create", {
        method: "POST",
        body: JSON.stringify({
          metadata: { title: "Unrelated local recording" },
        }),
      })
    ).json(),
  );
  assert.ok(unrelated?.id && unrelated.id !== capture.id);
  const captureStorage = () =>
    control.evaluate(
      async (id) =>
        (await indexedDB.databases()).some(({ name }) => name === `db:${id}`),
      capture.id,
    );
  assert.ok(await captureStorage());
  await control.evaluate(
    ({ start, length, oauthToken }) => {
      const originalFetch = window.fetch.bind(window);
      window.testUploadCalls = [];
      window.testUploadStage = "presign-error";
      const files = ["application/pdf", "image/png"].map(
        (content_type, index) => ({
          content_type,
          upload_url: `https://s3.amazonaws.com/arena_images-temp/uploads/fixture-${index}`,
          key: `uploads/fixture-${index}`,
        }),
      );
      window.fetch = async (input, init) => {
        const url = new URL(String(input), location.href);
        const stage = window.testUploadStage;
        const method = init?.method ?? "GET";
        let body;
        if (url.origin === location.origin && method === "DELETE") {
          window.testUploadCalls.push({ method, path: url.pathname });
          if (stage === "cleanup-error")
            return new Response(null, { status: 500 });
        }
        if (
          url.origin !== "https://api.are.na" ||
          url.pathname.startsWith("/v3/channels/")
        )
          return originalFetch(input, init);
        if (init.headers.Authorization !== `Bearer ${oauthToken}`)
          throw new Error("Unexpected bearer on upload API call");
        if (init.body) body = JSON.parse(init.body);
        window.testUploadCalls.push({ method, path: url.pathname, body });
        switch (`${method} ${url.pathname}`) {
          case "POST /v3/uploads/presign":
            if (stage === "presign-error") {
              await new Promise((resolve) => { window.releasePresign = resolve; });
              return new Response(null, { status: 500 });
            }
            return Response.json({ files });
          case "POST /v3/blocks":
            return Response.json({ id: 234 });
          case "PUT /v3/blocks/234":
            if (stage === "link-error")
              return new Response(null, { status: 500 });
            return Response.json({ id: 234 });
          case "GET /v3/blocks/234":
            if (["slow-processing", "processing"].includes(stage))
              return Response.json({ id: 234, state: "processing" });
            return Response.json({
              id: 234,
              state: stage === "processing-failed" ? "failed" : "available",
              type: "Attachment",
              attachment: {
                url: "https://attachments.are.na/234/archive.pdf",
                content_type: "application/pdf",
              },
              metadata: {
                wacz_start: start,
                wacz_length: stage === "wrong-range" ? length - 1 : length,
              },
            });
          default:
            throw new Error(
              `Unexpected fixture endpoint: ${method} ${url.pathname}`,
            );
        }
      };
    },
    { start, length: wacz.length, oauthToken },
  );

  const setStage = (stage) =>
    control.evaluate((value) => {
      window.testUploadStage = value;
    }, stage);
  const getCalls = () => control.evaluate(() => window.testUploadCalls);
  const confirm = control.locator("#upload");
  const clickUpload = async () => {
    const before = (await getCalls()).length;
    await control.locator("#upload:enabled").press("Enter");
    // Repeated retries can show the same previous status while the gated
    // session lookup is in flight. Wait for this attempt's first API call.
    await control.waitForFunction((count) => window.testUploadCalls.length > count, before);
  };
  const saveWacz = control.getByRole("button", { name: "Save WACZ locally" });
  await clickUpload();
  await control.locator("#uploadPdfDetail").filter({ hasText: "Getting upload URLs…" }).waitFor();
  assert.equal(await control.locator("#uploadProgress").getAttribute("value"), null);
  assert.equal(await signIn.isVisible(), false, "an authenticated upload must not show Sign in");
  await control.screenshot({ path: resolve(files, "upload-preparing.png"), fullPage: true });
  await control.waitForFunction(() => typeof window.releasePresign === "function");
  await control.evaluate(() => window.releasePresign());
  await control.getByText(/presign returned HTTP 500/).waitFor();
  assert.ok(await captureStorage());
  assert.ok(await saveWacz.isVisible());

  // Close the only viewer tab after opting in. Clear its site copy so the
  // broker has to reopen it and restore the extension copy through the gate.
  await viewer.bringToFront();
  await viewerAccount.click();
  await remember.check();
  await continueOAuth.click();
  await viewerAccount.waitFor();
  for (let i = 0; i < 60; i++) {
    const token = await worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key]?.token, EXT_SESSION);
    if (token === oauthToken) break;
    if (i === 59) assert.fail("Opt-in sign-in did not mirror to the extension");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await viewer.evaluate((key) => localStorage.removeItem(key), SITE_SESSION);
  const beforeRefocus = viewerLoads;
  await control.evaluate(() => {
    const state = document.getElementById("arenaAuthState");
    window.authStates = [];
    new MutationObserver(() => window.authStates.push(state.textContent)).observe(state, { childList: true });
  });
  await viewer.close();
  await focusControl();
  await control.waitForFunction(() => window.authStates.includes("Signed in to Are.na."));
  assert.ok(viewerLoads > beforeRefocus, "focus checks the saved sign-in with no viewer tab open");
  assert.ok(!(await control.evaluate(() => window.authStates)).includes("Not signed in."));
  assert.equal(await signIn.isVisible(), false);

  await setStage("link-error");
  await clickUpload();
  await control.getByText(STRINGS.extension.capture.upload.couldNotUploadToAreNaStorageTry).waitFor();
  assert.deepEqual(redirected, [], "Upload data must not follow a redirect");
  assert.ok(await captureStorage());
  assert.equal(await control.locator("#uploadTransfer").isVisible(), false);
  assert.equal((await getCalls()).some(({ method, path }) => method === "POST" && path === "/v3/blocks"), false);

  const awaitStored = async () => {
    for (let i = 0; (!releaseStorage || storedAssets.length < 2) && i < 150; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(releaseStorage, "Fixture should have received the PDF and held the response");
    assert.equal(storedAssets.length, 2);
  };
  const noPrematureCreate = async () => {
    assert.ok(await confirm.isDisabled());
    assert.ok(await captureStorage());
    assert.equal((await getCalls()).some(({ method, path }) => method === "POST" && path === "/v3/blocks"), false);
  };
  const pdfDetail = control.locator("#uploadPdfDetail");
  const coverConfirmed = control.locator("#uploadCoverDetail").filter({ hasText: "Storage confirmed" });
  const pdfBar = control.locator("#uploadProgress");
  const waitingForStorage = pdfDetail.filter({ hasText: /bytes.*waiting for upload confirmation/i });

  // Hold only the start of the PDF XHR so the cover can finish first. The
  // actual sends, progress events and responses all come from Chromium.
  await control.evaluate(() => {
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      if (!(body instanceof Blob) || body.type !== "application/pdf")
        return send.call(this, body);
      XMLHttpRequest.prototype.send = send;
      window.releaseFixturePdf = () => send.call(this, body);
    };
  });
  storageMode = "fail-pdf-response";
  await clickUpload();
  await coverConfirmed.waitFor();
  await pdfDetail.filter({ hasText: "No recent status update from Chrome" }).waitFor();
  assert.equal(await pdfBar.getAttribute("value"), null);
  assert.equal(storedAssets.length, 1, "Only the cover has reached storage");
  await noPrematureCreate();
  await control.screenshot({ path: resolve(files, "upload-cover-confirmed-pdf-indeterminate.png"), fullPage: true });
  await control.evaluate(() => window.releaseFixturePdf());
  await awaitStored();
  await noPrematureCreate();
  releaseStorage();
  await control.getByText(/rejected .*HTTP code 503/).waitFor();
  assert.equal(await control.locator("#uploadTransfer").isVisible(), false);
  assert.ok(await captureStorage());
  releaseStorage = undefined;
  storedAssets.length = 0;

  // Exercise real XMLHttpRequest upload events, not simulated percentages.
  storageMode = "hold-pdf-response";
  const network = await ctx.newCDPSession(control);
  await network.send("Network.enable");
  await network.send("Network.emulateNetworkConditions", {
    offline: false, latency: 0, downloadThroughput: -1,
    uploadThroughput: Math.max(4000, Math.floor(pdf.length / 5)),
  });
  await clickUpload();
  const waitForPdfPercent = (min) => control.waitForFunction((floor) => {
    const progress = document.getElementById("uploadProgress");
    return progress.hasAttribute("value") && progress.value / progress.max >= floor / 100 && progress.value < progress.max;
  }, min);
  await waitForPdfPercent(10);
  await coverConfirmed.waitFor();
  assert.equal(await signIn.isVisible(), false, "the restored upload is visibly signed in");
  const uploadCounts = await pdfBar.evaluate((bar) => ({ loaded: bar.value, total: bar.max }));
  assert.equal(uploadCounts.total, pdf.length);
  assert.ok(uploadCounts.loaded > 0 && uploadCounts.loaded < uploadCounts.total);
  assert.match(await pdfDetail.textContent(), /^[\d,]+ \/ [\d,]+ bytes$/);
  const uploadViewport = control.viewportSize();
  await control.setViewportSize({ width: 1024, height: 768 });
  await control.screenshot({ path: resolve(files, "upload-progress.png"), fullPage: true });
  await control.setViewportSize({ width: 390, height: 844 });
  await control.screenshot({ path: resolve(files, "upload-progress-mobile.png"), fullPage: true });
  await control.setViewportSize(uploadViewport);
  await waitForPdfPercent(60);
  await awaitStored();
  await waitingForStorage.waitFor();
  assert.equal(await pdfBar.getAttribute("value"), String(pdf.length));
  await noPrematureCreate();
  await control.screenshot({ path: resolve(files, "upload-waiting-for-storage.png"), fullPage: true });
  releaseStorage();
  await network.send("Network.emulateNetworkConditions", {
    offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  });
  await network.detach();
  await control.getByText(/updating it with the replay link failed/).waitFor();
  assert.equal(await control.locator("#uploadTransfer").isVisible(), false);
  assert.ok(await captureStorage());
  assert.ok(await saveWacz.isVisible());

  await setStage("processing");
  await clickUpload();
  await control.getByText(/still processing.*local capture/i).waitFor();
  assert.ok(await captureStorage());
  assert.ok(await saveWacz.isVisible());
  // Let the same verification pass see the failed processing result.
  await setStage("processing-failed");
  await control
    .getByText(/verify the PDF and archive range/)
    .waitFor();
  assert.ok(await captureStorage());

  await setStage("wrong-range");
  await clickUpload();
  await control
    .getByText(/verify the PDF and archive range/)
    .waitFor();
  assert.ok(await captureStorage());
  assert.ok(await saveWacz.isVisible());
  assert.equal(
    (await getCalls()).filter(({ method }) => method === "DELETE").length,
    0,
  );

  await setStage("cleanup-error");
  await clickUpload();
  await control.getByText(/confirm the success of the local cleanup/).waitFor();
  assert.ok(await captureStorage());
  assert.ok(await saveWacz.isVisible());

  const beforeSlow = (await getCalls()).length;
  await setStage("slow-processing");
  await clickUpload();
  const processing = control.locator("#state").filter({ hasText: /still processing.*local capture/i });
  await processing.waitFor();
  // Five GETs at 2-second intervals prove we kept polling beyond the previous
  // 6-second window, while Are.na still hasn't confirmed the attachment.
  await control.waitForFunction(
    (start) =>
      window.testUploadCalls
        .slice(start)
        .filter(
          ({ method, path }) => method === "GET" && path === "/v3/blocks/234",
        ).length >= 5,
    beforeSlow,
  );
  assert.ok(await processing.isVisible());
  assert.ok(await confirm.isDisabled());
  assert.ok(await captureStorage());
  assert.ok(await saveWacz.isVisible());
  assert.equal(
    (await getCalls())
      .slice(beforeSlow)
      .filter(({ method }) => method === "DELETE").length,
    0,
  );
  await control.screenshot({
    path: resolve(files, "upload-processing.png"),
    fullPage: true,
  });
  await setStage("available");
  await control
    .getByText(formatCopy(STRINGS.extension.capture.upload.savedAndCleaned, { blockId: 234 }))
    .waitFor({ timeout: 25_000 });
  assert.equal(
    (await getCalls())
      .slice(beforeSlow)
      .filter(({ method }) => method === "DELETE").length,
    1,
  );
  assert.equal(await captureStorage(), false);
  assert.deepEqual(
    (await listCaptures()).map(({ id }) => id),
    [unrelated.id],
  );
  assert.equal(await saveWacz.isVisible(), false);
  assert.equal(await confirm.isVisible(), false);
  assert.equal(
    await control
      .getByRole("link", { name: "Open block" })
      .getAttribute("href"),
    "https://www.are.na/block/234",
  );

  const uploadCalls = await getCalls();
  const creates = uploadCalls.filter(
    ({ method, path }) => method === "POST" && path === "/v3/blocks",
  );
  assert.equal(creates.length, 1, "Retries must not create duplicate blocks");
  assert.deepEqual(creates[0].body.channel_ids, [ownChannel.id]);
  assert.equal(creates[0].body.metadata.wacz_start, start);
  assert.equal(creates[0].body.metadata.wacz_length, wacz.length);
  assert.deepEqual(
    uploadCalls
      .filter(
        ({ method, path }) => method === "PUT" && path === "/v3/blocks/234",
      )
      .map(({ body }) => body.description),
    [
      "View the full web archive in your browser ==[here](https://rwp-na.stag.lol/#234)==",
      "View the full web archive in your browser ==[here](https://rwp-na.stag.lol/#234)==",
    ],
  );
  assert.deepEqual(
    storedAssets.sort((a, b) => a.type.localeCompare(b.type)),
    [
      { type: "application/pdf", sha256: hash(pdf), auth: undefined, cookie: undefined },
      { type: "image/png", sha256: hash(png), auth: undefined, cookie: undefined },
    ],
  );
  const savedPdf = control.waitForEvent("download");
  await control.getByRole("button", { name: STRINGS.extension.capture.save.pdfButton }).click();
  await (await savedPdf).saveAs(resolve(files, "post-upload.pdf"));
  assert.equal(
    hash(await readFile(resolve(files, "post-upload.pdf"))),
    hash(pdf),
  );
  await control.screenshot({
    path: resolve(files, "uploaded-ui.png"),
    fullPage: true,
  });
  console.log(
    "Are.na fixture: local saves and failures keep the recording, verified upload clears only that recording, PDF remains byte-exact.",
  );
  await writeFile(
    resolve(files, "capture.json"),
    JSON.stringify({
      url: `${fixture}/`,
      start,
      length: wacz.length,
      sha256: hash(wacz),
    }),
  );
  console.log(
    `Chrome: 1200×1200 cover starts at the top and restores scroll position and scrollbars, debounced Are.na suggestions and destination review, preview override, PDF, original page reload, second page recorded, exact WACZ at offset ${start}, length ${
      wacz.length
    }, sha256 ${hash(wacz)}`,
  );
} catch (e) {
  for (const p of ctx.pages()) {
    if (p.url().includes("upweb-control")) {
      console.error(await p.locator("body").innerText());
      await p.screenshot({ path: resolve(files, "capture-error.png") });
    }
  }
  throw e;
} finally {
  await ctx.close();
  store.close();
  server.close();
  await rm(root, { recursive: true, force: true });
}
