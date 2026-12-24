import { STRINGS } from "../copy/runtime.mjs";
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const folder = mkdtempSync(join(tmpdir(), 'upweb-copy-review-'));
const artifact = join(folder, 'index.html');
execFileSync(process.execPath, ['copy-review/build.mjs', artifact]);
const server = createServer((req, res) => {
  if (req.url !== '/') { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(readFileSync(artifact));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, acceptDownloads: true });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const url = `http://127.0.0.1:${server.address().port}/`;
  await page.goto(url);
  await page.getByRole('searchbox').fill('viewer.home.intro');
  assert.equal(await page.locator('#original').innerText(), STRINGS.viewer.home.intro);
  await page.getByText('Screen reference', { exact: true }).click();
  assert.ok(await page.locator('#reference-image').evaluate((image) => image.complete && image.naturalWidth > 0));
  if (process.env.UPWEB_OUTPUT) {
    mkdirSync(process.env.UPWEB_OUTPUT, { recursive: true });
    await page.screenshot({ path: join(process.env.UPWEB_OUTPUT, 'copy-review-desktop.png'), fullPage: true });
  }
  await page.locator('#edit').fill('An example edit.');
  await page.reload();
  await page.getByRole('searchbox').fill('viewer.home.intro');
  assert.equal(await page.locator('#edit').inputValue(), 'An example edit.');
  await page.getByRole('button', { name: /Review patch/ }).click();
  const diff = await page.locator('#diff').inputValue();
  assert.match(diff, /\+\s*"intro": "An example edit\."/);
  assert.match(diff, /diff --git a\/copy\/strings\.json b\/copy\/strings\.json/);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download patch' }).click();
  await (await download).saveAs(join(folder, 'upweb-copy.patch'));
  assert.equal(readFileSync(join(folder, 'upweb-copy.patch'), 'utf8'), diff);
  mkdirSync(join(folder, 'copy'));
  writeFileSync(join(folder, 'copy/strings.json'), readFileSync('copy/strings.json'));
  execFileSync('git', ['apply', '--check', 'upweb-copy.patch'], { cwd: folder });
  await page.getByRole('button', { name: 'Close patch preview' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('combobox', { name: 'Surface' }).selectOption('Extension');
  await page.getByRole('searchbox').fill('extension.capture.upload.savedAndCleaned');
  assert.equal(await page.locator('#original').innerText(), STRINGS.extension.capture.upload.savedAndCleaned);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.locator('#edit').fill('Saved');
  assert.match(await page.locator('#error').innerText(), /Keep each field/);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  if (process.env.UPWEB_OUTPUT) await page.screenshot({ path: join(process.env.UPWEB_OUTPUT, 'copy-review-mobile.png'), fullPage: true });
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server.close();
  rmSync(folder, { recursive: true, force: true });
}
