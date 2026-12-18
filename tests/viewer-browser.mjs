import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { viewerServer } from "../viewer/server.mjs";

const fixture = resolve(process.env.UPWEB_OUTPUT || "tests/fixtures");
const capture = await Bun.file(`${fixture}/capture.json`).json();
const pdf = await Bun.file(`${fixture}/embedded.pdf`).bytes();
const wacz = await Bun.file(`${fixture}/archive.wacz`).bytes();
const blockURL = "https://attachments.are.na/123/fixture.pdf";
const metadata = {
  upweb_version: 1,
  wacz_start: capture.start,
  wacz_length: capture.length,
};
let cdnHits = 0;
const server = viewerServer({
  port: 0,
  fetcher: async (url, init) => {
    if (String(url).startsWith("https://api.are.na/")) {
      const id = Number(String(url).split("/").at(-1));
      if (id === 404) return new Response("{}", { status: 404 });
      return Response.json({
        id,
        title: "Fixture archive",
        source: { url: capture.url },
        visibility: "public",
        state: "available",
        type: "Attachment",
        metadata: id === 422 ? null : metadata,
        attachment: {
          url: blockURL,
          file_size: pdf.length,
          content_type: "application/pdf",
        },
      });
    }
    assert.equal(String(url), blockURL);
    cdnHits++;
    if (process.env.FIXTURE_CDN === "range") {
      const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
      return new Response(pdf.subarray(+first, +last + 1), {
        status: 206,
        headers: { "Content-Range": `bytes ${first}-${last}/${pdf.length}` },
      });
    }
    return new Response(pdf);
  },
});
const origin = server.url.href.replace(/\/$/, "");
const browser = await chromium.launch({
  executablePath: process.env.CHROME || chromium.executablePath(),
  headless: true,
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1100, height: 800 },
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
  const range = await fetch(`${origin}/archive/123.wacz`, {
    headers: { Range: "bytes=3-7" },
  });
  assert.equal(range.status, 206);
  assert.deepEqual(
    new Uint8Array(await range.arrayBuffer()),
    wacz.subarray(3, 8),
  );
  if (process.env.FIXTURE_CDN !== "range") assert.equal(cdnHits, 1);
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
    await Bun.sleep(100);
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
  await page.screenshot({ path: `${fixture}/viewer-replay.png` });
  console.log(
    `Bun + ReplayWeb.page: landing, two error states, URL/ID, virtual range, and actual replay passed (${
      process.env.FIXTURE_CDN ?? "200 CDN fallback"
    }; ${cdnHits} attachment request(s)).`,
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
  server.stop(true);
}
