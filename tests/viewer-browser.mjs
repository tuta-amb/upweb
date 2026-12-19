import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

const fixture = resolve(process.env.UPWEB_OUTPUT || "tests/fixtures");
const capture = JSON.parse(await readFile(`${fixture}/capture.json`, "utf8"));
const pdf = await readFile(`${fixture}/embedded.pdf`);
const wacz = await readFile(`${fixture}/archive.wacz`);
const filename = "9a".repeat(16) + ".pdf";
const blockURL = `https://attachments.are.na/123/${filename}?1796987922`;
const mirrorPath = `/arena-attachments/123/${filename}`;
const mode = process.env.FIXTURE_CDN ?? "cdn";
const useS3 = mode === "range";
const s3Ranges = [];
const cdnRanges = [];
let capturedBlob;

async function assertFullPage(page) {
  const { header, frame, viewport, documentSize } = await page.evaluate(() => {
    const rect = (element) => element.getBoundingClientRect().toJSON();
    return {
      header: rect(document.querySelector("header")),
      frame: rect(
        document
          .querySelector("replay-web-page")
          .shadowRoot.querySelector("iframe"),
      ),
      viewport: { width: innerWidth, height: innerHeight },
      documentSize: {
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
      },
    };
  });
  assert.equal(frame.left, 0);
  assert.equal(frame.width, viewport.width);
  assert.equal(frame.top, header.bottom);
  assert.equal(frame.bottom, viewport.height);
  assert.deepEqual(documentSize, viewport);
  assert.ok(header.height <= (viewport.width <= 640 ? 96 : 44));
}

const types = {
  html: "text/html",
  js: "text/javascript",
  css: "text/css",
  woff2: "font/woff2",
};
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  // Optional fixed-bucket reverse proxy fixture, not part of the published site.
  if (path === mirrorPath) {
    s3Ranges.push(req.headers.range);
    if (!useS3) return res.writeHead(403).end();
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
    return res
      .writeHead(206, {
        "Content-Range": `bytes ${first}-${last}/${pdf.length}`,
        "Content-Length": +last - +first + 1,
      })
      .end(pdf.subarray(+first, +last + 1));
  }
  try {
    if (!/^\/viewer\/(?:[\w.-]+\/)*[\w.-]*$/.test(path))
      return res.writeHead(404).end();
    const asset = path.slice("/viewer/".length) || "index.html";
    let body = await readFile(resolve("dist/viewer", asset));
    if (asset === "index.html" && mode !== "cdn") {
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
  await page.route("https://api.are.na/v3/blocks/*", async (route) => {
    const id = Number(route.request().url().split("/").at(-1));
    const headers = { "Access-Control-Allow-Origin": "*" };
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
    cdnRanges.push(route.request().headers().range);
    return route.fulfill({
      body: pdf,
      headers: { "Access-Control-Allow-Origin": "*" },
    });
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
    .getByRole("heading", { name: "Replay an Are.na archive" })
    .waitFor();
  const downloadLink = page.getByRole("link", {
    name: "Download archive (.wacz)",
  });
  assert.equal(await downloadLink.count(), 0);
  await page.screenshot({ path: `${fixture}/viewer-landing.png` });
  await page
    .getByLabel("Are.na block URL or ID")
    .fill("https://www.are.na/block/404");
  await page.getByRole("button", { name: "Open archive" }).click();
  await page.getByText("This block was not found or is not public.").waitFor();
  await page.getByLabel("Are.na block URL or ID").fill("422");
  await page.getByRole("button", { name: "Open archive" }).click();
  await page
    .getByText("This block does not contain an upweb PDF with a WACZ archive.")
    .waitFor();
  await page.getByLabel("Are.na block URL or ID").fill("123");
  await page.getByRole("button", { name: "Open archive" }).click();
  await page.getByText("Fixture archive", { exact: true }).first().waitFor();
  const sizes = page.locator("#archive-sizes");
  assert.match(await sizes.innerText(), /^WACZ [\d.,]+ kB · PDF [\d.,]+ kB$/);
  assert.equal(
    await sizes.getAttribute("title"),
    `WACZ ${wacz.length.toLocaleString(
      "en-US",
    )} bytes · PDF ${pdf.length.toLocaleString("en-US")} bytes`,
  );
  const downloadEvent = page.waitForEvent("download");
  await downloadLink.click();
  const download = await downloadEvent;
  assert.equal(download.suggestedFilename(), "upweb-123.wacz");
  const downloadedPath = `${fixture}/viewer-${mode}.wacz`;
  await download.saveAs(downloadedPath);
  assert.deepEqual(await readFile(downloadedPath), wacz);
  capturedBlob = await page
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
  assert.deepEqual(s3Ranges, mode === "cdn" ? [] : expected);
  assert.deepEqual(cdnRanges, useS3 ? [] : expected);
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
  await assertFullPage(page);
  await page.screenshot({ path: `${fixture}/viewer-replay.png` });
  await page.setViewportSize({ width: 390, height: 640 });
  await assertFullPage(page);
  await page.screenshot({ path: `${fixture}/viewer-mobile.png` });
  await page.getByLabel("Are.na block URL or ID").fill("404");
  await page.getByRole("button", { name: "Open archive" }).click();
  await page.getByText("This block was not found or is not public.").waitFor();
  assert.equal(await downloadLink.count(), 0);
  assert.equal(await page.locator("#download").getAttribute("href"), null);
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
}
