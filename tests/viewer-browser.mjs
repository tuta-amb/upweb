import { STRINGS, formatCopy } from "../copy/runtime.mjs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { PDFDocument, PDFName } from "pdf-lib";
import { mockOAuth } from "./oauth-fixture.mjs";

const fixture = resolve(process.env.UPWEB_OUTPUT || "tests/fixtures");
const capture = JSON.parse(await readFile(`${fixture}/capture.json`, "utf8"));
const pdf = await readFile(`${fixture}/embedded.pdf`);
const wacz = await readFile(`${fixture}/archive.wacz`);
const filename = "9a".repeat(16) + ".pdf";
const blockURL = `https://attachments.are.na/123/${filename}?1796987922`;
const mirrorPath = `/arena-attachments/123/${filename}`;
const mode = process.env.FIXTURE_CDN ?? "cdn";
const useS3 = mode === "range";
const split = mode === "split";
// Hold the replay worker in "installing" longer than ReplayWeb.page's own
// reload retries, as on a slow device's first visit.
const slowInstall = 'self.addEventListener("install", (event) => event.waitUntil(new Promise((done) => setTimeout(done, 1000))));\n';
const s3Ranges = [];
const cdnRanges = [];
const token = "fixture-oauth-value";
const searches = [];
const channelRequests = [];
const channelPages = [];
const avatarURL = "https://static.avatars.are.na/31/fixture.svg";
const blockRequests = [];
const fakeBlocks = [
  [124, "Public typography notes", "Studio Archive", "public", "#174155"],
  [125, "Private research notebook", "Fixture account", "private", "#66395f"],
  [126, "Web design field index", "Studio Archive", "public", "#506245"],
  [127, "A field guide to indexes", "Lab notes", "public", "#544064"],
].map(([id, title, name, visibility, color]) => ({
  id, title, type: "Attachment", visibility, color, source: { url: capture.url },
  created_at: "2026-12-15T13:00:00Z", user: { name },
  metadata: { upweb_version: 1, wacz_start: capture.start, wacz_length: capture.length },
  attachment: { url: blockURL, file_size: pdf.length, content_type: "application/pdf" },
  image: { square: { src: `https://images.are.na/${id}/cover.svg` } },
}));
let capturedBlob;

async function assertFullPage(page) {
  const { header, start, frame, viewport, documentSize } = await page.evaluate(() => {
    const rect = (element) => element.getBoundingClientRect().toJSON();
    const note = document.querySelector("#replay-note");
    return {
      header: rect(document.querySelector("header")),
      start: note.hidden ? rect(document.querySelector("header")).bottom : rect(note).bottom,
      frame: rect(document.querySelector(".replay-host") ?? document.querySelector("replay-web-page").shadowRoot.querySelector("iframe")),
      viewport: { width: innerWidth, height: innerHeight },
      documentSize: {
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
      },
    };
  });
  assert.equal(frame.left, 0);
  assert.equal(frame.width, viewport.width);
  assert.equal(frame.top, start);
  assert.equal(frame.bottom, viewport.height);
  assert.deepEqual(documentSize, viewport);
  assert.ok(header.height <= (viewport.width <= 570 ? 112 : 49), `Header: ${header.height}px`);
}

const types = {
  html: "text/html",
  js: "text/javascript",
  css: "text/css",
  woff2: "font/woff2",
};
const replay = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  const asset = path === "/" ? "index.html" : path.slice(1);
  if (!/^(index\.html|bridge\.(js|css)|ui\.js|player\/(ui|sw)\.js)$/.test(asset)) return res.writeHead(404).end();
  res.setHeader("Content-Type", types[asset.split(".").at(-1)]);
  assert.equal(req.headers.authorization, undefined, "The replay host never receives the token");
  let body = await readFile(resolve("dist/viewer-replay-host", asset));
  if (asset === "player/sw.js") body = slowInstall + body;
  if (asset === "index.html") body = body.toString().replace(
    'name="upweb-viewer-origin" content="https://rwp-na.stag.lol"',
    `name="upweb-viewer-origin" content="${new URL(origin).origin}"`,
  );
  res.end(body);
});
await new Promise((ready) => replay.listen(0, "127.0.0.1", ready));
const replayOrigin = `http://127.0.0.1:${replay.address().port}`;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  // Optional fixed-bucket reverse proxy fixture, not part of the published site.
  if (path === mirrorPath) {
    s3Ranges.push(req.headers.range);
    if (!useS3) return res.writeHead(403).end();
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
    const body = pdf.subarray(+first, +last + 1);
    // Pace actual bytes over HTTP so the browser can render intermediate
    // progress. Don't mock ReadableStream or the viewer's progress callbacks.
    const slow = s3Ranges.length === 1;
    if (slow) await delay(300);
    res.writeHead(206, {
      "Content-Range": `bytes ${first}-${last}/${pdf.length}`,
      "Content-Length": body.length,
    });
    if (!slow) return res.end(body);
    const chunk = Math.ceil(body.length / 8);
    for (let i = 0; i < body.length && !res.destroyed; i += chunk) {
      res.write(body.subarray(i, i + chunk));
      await delay(300);
    }
    return res.end();
  }
  try {
    if (!/^\/viewer\/(?:[\w.-]+\/)*[\w.-]*$/.test(path))
      return res.writeHead(404).end();
    const asset = path.endsWith("/oauth") ? "index.html" : path.slice("/viewer/".length) || "index.html";
    let body = await readFile(resolve("dist/viewer", asset));
    if (asset === "isolated-replay/sw.js") body = slowInstall + body;
    if (asset === "index.html") {
      body = body.toString().replace(
        'name="upweb-replay-host" content="https://sandbox-rwp-na.stag.lol/"',
        `name="upweb-replay-host" content="${split ? `${replayOrigin}/` : ""}"`,
      );
      body = body.replace('content="https://rwp-na.stag.lol/oauth"', `content="${origin}oauth"`);
    }
    if (asset === "index.html" && ["range", "failed-mirror"].includes(mode)) {
      body = body
        .toString()
        .replace(
          'name="upweb-s3-proxy" content=""',
          'name="upweb-s3-proxy" content="/arena-attachments/"',
        );
    }
    res.setHeader(
      "Content-Type",
      types[asset.split(".").at(-1)] || "application/octet-stream",
    );
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const origin = `http://127.0.0.1:${server.address().port}/viewer/`;
const browser = await chromium.launch({
  executablePath: process.env.CHROME || chromium.executablePath(),
  headless: true,
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    locale: "en-US",
  });
  const oauth = await mockOAuth(page, `${origin}oauth`, token);
  const signIn = page.getByRole("button", { name: "Sign in to Are.na" });
  const continueToAreNa = page.getByRole("button", { name: "Continue to Are.na" });
  const account = page.getByRole("button", { name: /^Are.na account: @fixture-viewer$/ });
  const signOut = page.getByRole("button", { name: "Sign out" });
  await page.context().route("https://www.are.na/block/*", async (route) => {
    const headers = await route.request().allHeaders();
    assert.equal(headers.authorization, undefined);
    assert.equal(headers.referer, undefined);
    return route.fulfill({ contentType: "text/html", body: "<title>Are.na fixture block</title>" });
  });
  const blockLink = page.locator("#archive-info").getByRole("link", { name: "On Are.na", exact: true });
  async function checkAreNaBlock(link, id, { open = false } = {}) {
    await link.waitFor();
    const href = `https://www.are.na/block/${id}`;
    assert.equal(await link.getAttribute("href"), href);
    assert.equal(await link.getAttribute("target"), "_blank");
    assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
    if (!open) return;
    const oldURL = page.url();
    const [tab] = await Promise.all([page.waitForEvent("popup"), link.click()]);
    await tab.waitForURL(href);
    assert.equal(await tab.evaluate(() => window.opener), null);
    assert.equal(page.url(), oldURL, "Opening Are.na does not navigate the viewer");
    await tab.close();
  }
  await page.route("https://api.are.na/v3/blocks/*", async (route) => {
    const id = Number(route.request().url().split("/").at(-1));
    const headers = { "Access-Control-Allow-Origin": "*" };
    const auth = (await route.request().allHeaders()).authorization;
    blockRequests.push([id, auth]);
    if (id === 125) return auth === `Bearer ${token}`
      ? route.fulfill({ headers, json: fakeBlocks[1] })
      : route.fulfill({ status: 404, headers });
    if (id === 404) return route.fulfill({ status: 404, headers });
    return route.fulfill({
      headers,
      json: {
        id,
        title: "Fixture archive",
        source: { url: capture.url },
        visibility: "public",
        state: "available",
        type: "Attachment",
        metadata:
          id === 422
            ? null
            : {
                upweb_version: 1,
                wacz_start: capture.start,
                wacz_length: capture.length,
              },
        attachment: {
          url: blockURL,
          // Exercise Content-Range fallback when the block has no file size.
          file_size: useS3 ? undefined : pdf.length,
          content_type: "application/pdf",
        },
      },
    });
  });
  await page.route(blockURL, async (route) => {
    assert.equal((await route.request().allHeaders()).authorization, undefined);
    cdnRanges.push(route.request().headers().range);
    return route.fulfill({
      body: pdf,
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  });
  await page.route("https://api.are.na/v3/me", async (route) => {
    const auth = (await route.request().allHeaders()).authorization;
    if (auth !== `Bearer ${token}`) return route.fulfill({ status: 401 });
    return route.fulfill({ json: { id: 31, username: "fixture-viewer", avatar: avatarURL, email: "not-for-ui@example.test" } });
  });
  await page.route(avatarURL, async (route) => {
    assert.equal((await route.request().allHeaders()).authorization, undefined);
    assert.equal((await route.request().allHeaders()).referer, undefined);
    await route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#78a9ff"/><circle cx="10" cy="10" r="6" fill="#0f62fe"/></svg>' });
  });
  await page.route("https://api.are.na/v3/users/31/contents?**", async (route) => {
    const q = new URL(route.request().url()).searchParams;
    assert.equal((await route.request().allHeaders()).authorization, `Bearer ${token}`);
    assert.equal(q.get("type"), "Channel");
    assert.equal(q.get("sort"), "updated_at_desc");
    const page = Number(q.get("page"));
    channelPages.push(page);
    const own = { id: 91, slug: "_-notes", title: "Private research", type: "Channel", visibility: "private", owner: { type: "User", id: 31 } };
    return route.fulfill({ json: page === 1 ? {
      data: [own, { ...own, id: 92, title: "Group archive", owner: { type: "Group", id: 31 } }],
      meta: { next_page: 2 },
    } : {
      data: [{ ...own, id: 93, slug: "public-notes", title: "Public notes", visibility: "closed" }],
      meta: { prev_page: 1 },
    } });
  });
  await page.route("https://api.are.na/v3/channels/**", async (route) => {
    const url = new URL(route.request().url());
    const auth = (await route.request().allHeaders()).authorization;
    channelRequests.push([url.pathname, auth]);
    return route.fulfill({ json: { id: 91, slug: "_-notes", title: "Private research" } });
  });
  await page.route("https://api.are.na/v3/search?**", async (route) => {
    const url = new URL(route.request().url());
    const auth = (await route.request().allHeaders()).authorization;
    const q = url.searchParams;
    searches.push([Object.fromEntries(q), auth]);
    if (auth !== `Bearer ${token}`) return route.fulfill({ status: 401 });
    const page = Number(q.get("page"));
    const channel = q.get("channel_id");
    const byUser = q.get("user_id");
    const all = byUser === "31" ? [fakeBlocks[1]] : channel ? [fakeBlocks[1], fakeBlocks[3]] : fakeBlocks;
    const text = q.get("query");
    const filtered = text === "*" ? all : all.filter((b) => b.title.toLowerCase().includes(text.toLowerCase()));
    const items = page === 1 ? filtered : fakeBlocks.slice(0, 1);
    return route.fulfill({ json: {
      data: [...items, { ...fakeBlocks[0], id: 777, title: "Unrelated PDF", metadata: {} }],
      meta: { total_count: filtered.length + (channel ? 0 : 1), next_page: !channel && page === 1 ? 2 : null, prev_page: page === 2 ? 1 : null },
    } });
  });
  await page.route("https://images.are.na/**", async (route) => {
    assert.equal((await route.request().allHeaders()).authorization, undefined);
    const id = Number(new URL(route.request().url()).pathname.split("/")[1]);
    const { title, color } = fakeBlocks.find((block) => block.id === id);
    await route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240"><rect width="240" height="240" fill="${color}"/><g fill="#ffffff" opacity=".8"><rect x="30" y="31" width="21" height="4"/><rect x="30" y="56" width="180" height="1"/><rect x="30" y="183" width="180" height="1"/><circle cx="120" cy="120" r="48" fill="none" stroke="#fff"/><path d="M50 140 L96 101 L120 130 L156 91 L190 145Z" opacity=".42"/><text x="30" y="205" font-size="9" font-family="sans-serif">${title}</text></g></svg>` });
  });
  page.on("pageerror", (error) => console.error("viewer:", error));
  page.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "warning")
      console.log(msg.text());
  });
  page.on("response", async (r) => {
    if (r.status() >= 400) console.log("http", r.status(), r.url());
  });
  await page.goto(origin);
  await page
    .getByRole("heading", { name: STRINGS.viewer.home.heading })
    .waitFor();
  const downloadLink = page.getByRole("link", {
    name: "Download archive (.wacz)",
  });
  assert.equal(await downloadLink.count(), 0);
  assert.equal(await blockLink.count(), 0);
  assert.equal(await page.locator("#archive-arena").getAttribute("href"), null);
  assert.match(await page.locator("#build-footer").innerText(), /^rwp-na \d+\.\d+\.\d+ \([0-9a-f]{7,}\) · ReplayWeb\.page \d+\.\d+\.\d+$/);
  await page.screenshot({ path: `${fixture}/viewer-landing.png` });
  const open = page.getByLabel(STRINGS.viewer.archive.openForm.inputLabel);
  await open.fill("https://www.are.na/fixture/_-notes");
  await page.getByRole("button", { name: "Open archive" }).click();
  await page.waitForURL(/#channel\?ref=_-notes$/);
  await page.getByText(STRINGS.viewer.search.signInToAreNaToSearchAreNa).waitFor();
  await page.getByRole("link", { name: "rwp-na home" }).click();
  await page
    .getByLabel(STRINGS.viewer.archive.openForm.inputLabel)
    .fill("https://www.are.na/block/404");
  await page.getByRole("button", { name: "Open archive" }).click();
  await page.getByText(STRINGS.viewer.archive.thisBlockWasNotFoundOrIs).waitFor();
  await page.getByLabel(STRINGS.viewer.archive.openForm.inputLabel).fill("422");
  await page.getByRole("button", { name: "Open archive" }).click();
  await page
    .getByText(STRINGS.viewer.archive.thisBlockDoesNotContainAnUpweb)
    .waitFor();
  await page.getByLabel(STRINGS.viewer.archive.openForm.inputLabel).fill("123");
  await page.getByRole("button", { name: "Open archive" }).click();
  if (useS3) {
    const bar = page.getByRole("progressbar");
    await page.getByText(STRINGS.viewer.connectingToArchiveStorage).waitFor();
    assert.equal(await bar.getAttribute("value"), null);
    await page.waitForFunction(() => {
      const progress = document.getElementById("archive-load-progress");
      return progress.value > 0 && progress.value < progress.max;
    });
    assert.equal(await bar.getAttribute("max"), String(wacz.length));
    assert.match(await bar.getAttribute("aria-valuetext"), /^[\d,]+ of [\d,]+ bytes$/);
    assert.match(await page.locator("#archive-load-bytes").textContent(), /^[\d,]+ \/ [\d,]+ bytes$/);
    await page.screenshot({ path: `${fixture}/viewer-progress-desktop.png` });
    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${fixture}/viewer-progress-mobile.png` });
    await page.setViewportSize(viewport);
  }
  await page.getByText("Fixture archive", { exact: true }).first().waitFor();
  await page.locator("#archive-loading").waitFor({ state: "hidden" });
  await checkAreNaBlock(blockLink, 123, { open: mode === "cdn" });
  const downloads = page.getByRole("button", { name: "Download", exact: true });
  const menu = page.getByRole("button", { name: "rwp-na", exact: true });
  const quickOpen = page.getByRole("button", { name: STRINGS.viewer.archive.quickOpenMenu, exact: true });
  await menu.click();
  assert.equal(await page.locator("#archive-menu-panel a:visible").count(), 3);
  assert.equal(await page.locator("#build-footer").isVisible(), false);
  assert.match(await page.locator("#build-version").innerText(), /^rwp-na \d+\.\d+\.\d+ \([0-9a-f]{7,}\)\s+ReplayWeb\.page \d+\.\d+\.\d+$/);
  await page.keyboard.press("Escape");
  assert.equal(await menu.getAttribute("aria-expanded"), "false");
  await downloads.click();
  const pdfLink = page.locator("#download-pdf[href]");
  const plainLink = page.locator("#download-plain[href]");
  await plainLink.waitFor();
  async function downloadFile(link, filename) {
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    assert.equal(download.suggestedFilename(), filename);
    assert.equal(await download.failure(), null);
    return readFile(await download.path());
  }
  assert.deepEqual(await downloadFile(downloadLink, "rwp-na-123.wacz"), wacz);
  assert.deepEqual(await downloadFile(pdfLink, "rwp-na-123.pdf"), pdf);
  const plain = await downloadFile(plainLink, "rwp-na-123-plain.pdf");
  const stripped = await PDFDocument.load(plain);
  assert.equal(stripped.getPageCount(), (await PDFDocument.load(pdf)).getPageCount());
  assert.equal(stripped.catalog.has(PDFName.of("AF")), false);
  assert.equal(stripped.catalog.lookup(PDFName.of("Names")).has(PDFName.of("EmbeddedFiles")), false);
  assert.equal(plain.includes(wacz), false);
  for (const [part, bytes] of [["wacz", wacz], ["pdf", pdf], ["plain", plain]])
    assert.equal(await page.locator(`#size-${part}`).getAttribute("title"), `${bytes.length.toLocaleString("en-US")} bytes`);
  await page.screenshot({ path: `${fixture}/viewer-download-${mode}.png` });
  await page.keyboard.press("Escape");
  await quickOpen.click();
  assert.equal(await open.evaluate((element) => element === document.activeElement), true);
  await page.keyboard.press("Escape");
  const playerPage = split ? page.frameLocator(".replay-host") : page;
  capturedBlob = await playerPage
    .locator("replay-web-page")
    .evaluate(async (player) => {
      const blob = await (
        await fetch(player.getAttribute("source"))
      ).arrayBuffer();
      return Array.from(new Uint8Array(blob));
    });
  assert.deepEqual(Buffer.from(capturedBlob), wacz);
  const expected = [
    `bytes=${capture.start}-${capture.start + capture.length - 1}`,
  ];
  assert.deepEqual(s3Ranges, ["cdn", "split"].includes(mode) ? [] : expected);
  assert.deepEqual(cdnRanges, useS3 ? [undefined] : [...expected, undefined]);
  const deadline = Date.now() + 15_000;
  while (
    Date.now() < deadline &&
    !(await Promise.any(
      page.frames().map(async (f) => {
        if (
          await f.getByRole("heading", { name: "First captured page" }).count()
        )
          return true;
        throw new Error("Not the replay frame");
      }),
    ).catch(() => false))
  )
    await new Promise((done) => setTimeout(done, 100));
  assert(
    await Promise.any(
      page.frames().map(async (f) => {
        assert.equal(
          await f.getByRole("heading", { name: "First captured page" }).count(),
          1,
        );
        return true;
      }),
    ),
  );
  const capturedPage = page.frames().find((frame) => /mp_\//.test(frame.url()));
  assert.ok(capturedPage, "The fixture document has a replay frame");
  if (split) {
    assert.equal(new URL(capturedPage.url()).origin, replayOrigin);
    assert.equal(await page.locator(".replay-host").evaluate((frame) => frame.contentDocument), null);
  } else {
    assert.equal(await capturedPage.evaluate(() => self.origin), "null", "The replayed document has an opaque origin");
  }
  if (split) {
    await capturedPage.waitForFunction(() => document.documentElement.dataset.fixtureScript === "loaded");
    assert.equal(await capturedPage.evaluate(() => getComputedStyle(document.querySelector("main")).color), "rgb(16, 74, 103)");
    assert.equal(await page.locator("#replay-note").isVisible(), false);
  } else {
    assert.equal(await page.locator("#replay-note").innerText(), STRINGS.viewer.archive.safePreviewArchivedStylesImagesAndScripts);
  }
  await capturedPage.getByRole("link", { name: "Second page" }).click();
  await capturedPage.getByRole("heading", { name: "Second captured page" }).waitFor();
  if (!split) assert.equal(await capturedPage.evaluate(() => self.origin), "null");
  await assertFullPage(page);
  await page.screenshot({ path: `${fixture}/viewer-replay.png` });
  await page.setViewportSize({ width: 320, height: 640 });
  await assertFullPage(page);
  await downloads.click();
  const panel = await page.locator("#download-panel").boundingBox();
  assert.ok(panel.x >= 0 && panel.x + panel.width <= 320);
  await page.screenshot({ path: `${fixture}/viewer-mobile-download-${mode}.png` });
  await quickOpen.click();
  await page.screenshot({ path: `${fixture}/viewer-mobile-open-${mode}.png` });
  await open.fill("are.na/channel/_-notes");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.waitForURL(/#channel\?ref=_-notes$/);
  await page.getByText(STRINGS.viewer.search.signInToAreNaToSearchAreNa).waitFor();
  await page.getByRole("link", { name: "rwp-na home" }).click();
  await open.fill("404");
  await page.getByRole("button", { name: "Open archive" }).click();
  await page.getByText(STRINGS.viewer.archive.thisBlockWasNotFoundOrIs).waitFor();
  assert.equal(await downloadLink.count(), 0);
  assert.equal(await blockLink.count(), 0);
  assert.equal(await page.locator("#archive-arena").getAttribute("href"), null);
  assert.equal(await page.locator("#download").getAttribute("href"), null);
  if (mode === "cdn") {
    await page.setViewportSize({ width: 1120, height: 760 });
    const channelLink = page.locator(".browse-heading").getByRole("link", { name: "On Are.na", exact: true });
    await page.goto(`${origin}#channel?ref=_-notes`);
    await page.getByText(STRINGS.viewer.search.signInToAreNaToSearchAreNa).waitFor();
    await channelLink.waitFor();
    assert.equal(await channelLink.getAttribute("href"), "https://www.are.na/channel/_-notes");
    assert.equal(await channelLink.getAttribute("target"), "_blank");
    assert.equal(await channelLink.getAttribute("rel"), "noopener noreferrer");
    assert.equal(await page.locator("#results li").count(), 0);
    await page.getByRole("link", { name: "Search", exact: true }).click();
    await page.getByText(STRINGS.viewer.search.signInToAreNaToSearchAreNa).waitFor();
    await page.getByRole("heading", { name: "Search archives", exact: true }).waitFor();
    await channelLink.waitFor({ state: "detached" });
    assert.equal(await page.locator("#channel-arena").getAttribute("href"), null);
    assert.deepEqual(searches, []);
    await signIn.click();
    assert.equal(await page.getByRole("checkbox", { name: /Remember sign-in/ }).isVisible(), false);
    await page.screenshot({ path: `${fixture}/viewer-token.png` });
    // A wrong state must never be sent to the token exchange endpoint.
    oauth.mismatch = true;
    await continueToAreNa.click();
    await page.getByText(/didn't start in this tab/).waitFor();
    assert.equal(oauth.exchanges(), 0);
    assert.equal(new URL(page.url()).search, "");
    oauth.mismatch = false;
    await continueToAreNa.click();
    await page.getByRole("link", { name: /Public typography notes/ }).waitFor();
    const searchCard = page.locator("#results li").filter({ hasText: "Public typography notes" });
    assert.equal(await searchCard.locator(".result-card").getAttribute("href"), "#124");
    await checkAreNaBlock(searchCard.getByRole("link", { name: "On Are.na", exact: true }), 124, { open: true });
    assert.equal(await page.getByText("Unrelated PDF").count(), 0);
    assert.equal(searches[0][1], `Bearer ${token}`);
    assert.deepEqual(searches[0][0], {
      query: "*", type: "Attachment", ext: "pdf", "metadata[upweb_version]": "1",
      sort: "score_desc", scope: "all", page: "1", per: "24",
    });
    assert.equal(page.url().includes(token), false);
    assert.equal(page.url().includes("fixture-authorization-code"), false);
    assert.equal((await page.content()).includes(token), false);
    await page.waitForFunction(() => [...document.querySelectorAll(".result-cover img")].every((img) => img.complete && img.naturalWidth > 0));
    await page.screenshot({ path: `${fixture}/viewer-search.png` });
    await page.getByLabel("Sort", { exact: true }).selectOption("random");
    await page.locator("#browse-form").getByRole("button", { name: "Search" }).click();
    await page.waitForURL(/sort=random&seed=/);
    await page.getByRole("link", { name: "Next" }).click();
    await page.getByText("Page 2", { exact: true }).waitFor();
    assert.equal(searches.at(-1)[0].page, "2");
    assert.equal(searches.at(-1)[0].seed, searches.at(-2)[0].seed);
    await page.getByRole("link", { name: "Channel", exact: true }).click();
    await page.getByLabel(STRINGS.viewer.search.areNaChannelURLSlugOrID).fill("https://www.are.na/fixture/_-notes");
    await page.getByLabel("Sort", { exact: true }).selectOption("name_asc");
    await page.locator("#browse-form").getByRole("button", { name: "Search" }).click();
    await page.getByRole("heading", { name: "Private research", exact: true }).waitFor();
    await page.getByRole("link", { name: /Private research notebook/ }).waitFor();
    assert.equal(await channelLink.getAttribute("href"), "https://www.are.na/channel/_-notes");
    const channelCard = page.locator("#results li").filter({ hasText: "Private research notebook" });
    assert.equal(await channelCard.locator(".result-card").getAttribute("href"), "#125");
    await checkAreNaBlock(channelCard.getByRole("link", { name: "On Are.na", exact: true }), 125);
    assert.deepEqual(channelRequests, [["/v3/channels/_-notes", `Bearer ${token}`]]);
    assert.equal(searches.at(-1)[0].channel_id, "91");
    assert.equal(searches.at(-1)[0].sort, "name_asc");
    await page.getByLabel(STRINGS.viewer.search.areNaChannelURLSlugOrID).fill("91");
    await page.getByLabel("User ID (optional)").fill("31");
    await page.locator("#browse-form").getByRole("button", { name: "Search" }).click();
    await page.getByRole("heading", { name: "Channel 91", exact: true }).waitFor();
    await page.getByRole("link", { name: /Private research notebook/ }).waitFor();
    assert.equal(await page.getByRole("link", { name: /A field guide to indexes/ }).count(), 0);
    assert.equal(searches.at(-1)[0].user_id, "31");
    assert.equal(searches.at(-1)[0].channel_id, "91");
    assert.equal(channelRequests.length, 1, "numeric channel ID skips the metadata request");
    assert.equal(await channelLink.getAttribute("href"), "https://www.are.na/channel/91");
    await page.getByLabel("Search terms").fill("No matching capture");
    await page.locator("#browse-form").getByRole("button", { name: "Search" }).click();
    await page.getByText(STRINGS.viewer.search.empty).waitFor();
    assert.equal(await channelLink.getAttribute("href"), "https://www.are.na/channel/91");
    await account.waitFor();
    await page.waitForFunction(() => document.querySelector("#token-avatar").naturalWidth === 20);
    assert.equal(await page.getByText("not-for-ui@example.test").count(), 0);
    await page.getByRole("link", { name: "My channels" }).click();
    await page.getByRole("link", { name: /Private research 91 · Private/ }).waitFor();
    assert.equal(await page.getByRole("link", { name: /Group archive/ }).count(), 0);
    await page.screenshot({ path: `${fixture}/viewer-my-channels.png` });
    await page.getByRole("link", { name: "Next" }).click();
    await page.getByRole("link", { name: /Public notes 93 · Closed/ }).waitFor();
    await page.getByRole("link", { name: "Previous" }).click();
    await page.getByRole("link", { name: /Private research 91 · Private/ }).waitFor();
    assert.deepEqual(channelPages, [1, 2, 1]);
    await page.setViewportSize({ width: 390, height: 700 });
    await page.screenshot({ path: `${fixture}/viewer-my-channels-mobile.png` });
    await page.getByRole("link", { name: /Private research 91 · Private/ }).click();
    await page.getByRole("heading", { name: "Private research", exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 700 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.waitForFunction(() => [...document.querySelectorAll(".result-cover img")].every((img) => img.complete && img.naturalWidth > 0));
    await page.screenshot({ path: `${fixture}/viewer-channel-mobile.png` });
    await page.getByRole("link", { name: /Private research notebook/ }).click();
    await page.locator("#archive-title").getAttribute("title").then(async (title) => {
      if (title !== "Private research notebook") await page.waitForFunction(() => document.querySelector("#archive-title").title === "Private research notebook");
    });
    assert.deepEqual(blockRequests.at(-1), [125, `Bearer ${token}`]);
    await checkAreNaBlock(blockLink, 125);
    await page.goBack();
    await page.getByRole("heading", { name: "Private research", exact: true }).waitFor();
    await account.click();
    await page.getByText(formatCopy(STRINGS.viewer.signIn.accountDetails, { username: "fixture-viewer", userId: 31 })).waitFor();
    await page.getByText(/session ends when you reload or close this tab/i).waitFor();
    oauth.badToken = true;
    await continueToAreNa.click();
    await page.getByText(/Are.na rejected this sign-in/).waitFor();
    assert.equal(await signOut.isVisible(), false, "a rejected grant clears the viewer session");
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByText(STRINGS.viewer.search.signInToAreNaToSearchAreNa).waitFor();
    console.log("Search, private replay, PKCE, rejected state, bearer scoping, and revoked grant passed.");
  }
  if (split) {
    await page.setViewportSize({ width: 1120, height: 760 });
    await page.getByRole("link", { name: "Search", exact: true }).click();
    await page.getByText(STRINGS.viewer.search.signInToAreNaToSearchAreNa).waitFor();
    const remember = page.getByRole("checkbox", { name: /Remember sign-in/ });
    const result = page.getByRole("link", { name: /Private research notebook/ });
    await signIn.click();
    await remember.waitFor();
    assert.equal(await remember.isChecked(), false);
    await continueToAreNa.click();
    await result.waitFor();
    await page.reload();
    await page.getByText(STRINGS.viewer.search.signInToAreNaToSearchAreNa).waitFor();
    await signIn.click();
    await remember.waitFor();
    assert.equal(await remember.isChecked(), false);
    await page.screenshot({ path: `${fixture}/viewer-remember-token.png` });
    await remember.check();
    await continueToAreNa.click();
    await result.waitFor();
    await page.reload();
    await result.waitFor();
    assert.equal(page.url().includes(token), false);
    assert.equal(page.url().includes("fixture-authorization-code"), false);
    assert.equal((await page.content()).includes(token), false);
    const nav = page.waitForEvent("framenavigated", {
      predicate: (frame) => frame.url().startsWith(replayOrigin) && /mp_\//.test(frame.url()),
    });
    await result.click();
    const privateReplay = await nav;
    await privateReplay.getByRole("heading", { name: "First captured page" }).waitFor();
    assert.deepEqual(blockRequests.at(-1), [125, `Bearer ${token}`]);
    await menu.click();
    await account.click();
    assert.equal(await remember.isChecked(), true);
    await page.getByText("Remembered on this browser.").waitFor();
    await signOut.click();
    await page.getByText(STRINGS.viewer.archive.thisBlockWasNotFoundOrIs).waitFor();
    await page.reload();
    await page.getByText(STRINGS.viewer.archive.thisBlockWasNotFoundOrIs).waitFor();
    assert.deepEqual(blockRequests.at(-1), [125, undefined]);
    console.log("Opt-in token survives reload, opens a private archive across origins, then is removed by sign-out.");
  }
  console.log(
    `Static ReplayWeb.page: landing, two error states, URL/ID, byte-exact WACZ download, and full-page desktop/mobile replay passed (${s3Ranges.length} S3 request(s), ${cdnRanges.length} attachments.are.na request(s)).`,
  );
} catch (err) {
  const page = browser.contexts()[0].pages()[0];
  for (const frame of page.frames())
    console.error(
      frame.url(),
      (await frame.locator("body").innerText()).slice(0, 2000),
    );
  await page.screenshot({ path: `${fixture}/viewer-error.png` });
  throw err;
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
  await new Promise((done) => replay.close(done));
}
