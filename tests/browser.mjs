import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { chromium } from "playwright-core";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const server = createServer(({ url }, res) => {
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(
    url === "/second"
      ? "<title>Second page</title><h1>Second captured page</h1>"
      : `<!doctype html><title>Readable fixture</title><meta name="viewport" content="width=device-width"><main><h1>First captured page</h1><p>Archive me, including links and page styles.</p><a href="/second">Second page</a></main>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const root = await mkdtemp(`${tmpdir()}/upweb-`);
const extension = resolve("dist/ext");
const files = resolve(process.env.UPWEB_OUTPUT || `${root}/artifacts`);
await mkdir(files, { recursive: true });
const ctx = await chromium.launchPersistentContext(root, {
  executablePath: process.env.CHROME || chromium.executablePath(),
  headless: true,
  args: [
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    "--no-sandbox",
  ],
  acceptDownloads: true,
});
try {
  const worker =
    ctx.serviceWorkers()[0] ??
    (await ctx.waitForEvent("serviceworker", { timeout: 15000 }));
  worker.on("console", (msg) => {
    if (msg.type() === "error") console.error("worker:", msg.text());
  });
  const origin = `chrome-extension://${new URL(worker.url()).host}`;
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  assert.equal(manifest.name, "upweb");
  assert.equal(manifest.action.default_title, "upweb");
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
  assert.equal(await launcher.title(), "upweb");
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
    await control.getByLabel("Maximum packaged PDF (decimal MB)").inputValue(),
    "250",
  );
  await settings.click();
  await control.getByRole("button", { name: "Capture cover" }).click();
  await control
    .getByRole("button", { name: "Confirm, export PDF and start recording" })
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
  await writeFile(resolve(files, "cover.png"), png);
  await control.getByLabel("Apply automatic readability tweaks").uncheck();
  await control.getByText("Automatic tweaks are off.").waitFor();
  await site.evaluate(
    () =>
      (document.querySelector("h1").textContent = "Manual changes are printed"),
  );
  await control.screenshot({ path: resolve(files, "capture-ui.png") });
  await control
    .getByRole("button", { name: "Confirm, export PDF and start recording" })
    .click();
  await control
    .getByText("Recording is on.", { exact: false })
    .waitFor({ timeout: 15000 });
  await site.getByRole("heading", { name: "First captured page" }).waitFor();
  await site.getByRole("link", { name: "Second page" }).click();
  await site.getByRole("heading", { name: "Second captured page" }).waitFor();
  await control.getByText(/0 pending request/).waitFor({ timeout: 10000 });
  await control
    .getByRole("button", { name: "Stop recording and pack PDF" })
    .click();
  await control
    .getByText("Ready to save locally or upload to Are.na.")
    .waitFor({ timeout: 25000 });
  const start = +(await control.locator("#bytes").textContent())
    .match(/byte ([\d,]+)/)[1]
    .replaceAll(",", "");
  for (const [kind, path] of [
    ["PDF", "embedded.pdf"],
    ["WACZ", "archive.wacz"],
  ]) {
    const event = control.waitForEvent("download");
    await control.getByRole("button", { name: `Save ${kind} locally` }).click();
    await (await event).saveAs(resolve(files, path));
  }
  const pdf = await readFile(resolve(files, "embedded.pdf"));
  const wacz = await readFile(resolve(files, "archive.wacz"));
  assert.equal(hash(pdf.subarray(start, start + wacz.length)), hash(wacz));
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
    `Chrome: 1200×1200 cover, preview override, PDF, original page reload, second page recorded, exact WACZ at offset ${start}, length ${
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
  server.close();
  await rm(root, { recursive: true, force: true });
}
