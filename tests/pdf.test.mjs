import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { embedArchive } from "../src/upweb/pdf.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("WACZ replaces no page data and is an unfiltered named attachment", async () => {
  const src = await PDFDocument.create();
  src.addPage([600, 600]);
  const wacz = new Uint8Array([
    80,
    75,
    3,
    4,
    0,
    255,
    ...new TextEncoder().encode("\nendstream\n"),
  ]);
  const { bytes, start, length } = await embedArchive(await src.save(), wacz);
  assert.equal(hash(bytes.subarray(start, start + length)), hash(wacz));
  const out = await PDFDocument.load(bytes);
  assert.equal(out.getPageCount(), 1);
  const attachment = out.catalog.lookup(PDFName.of("AF")).lookup(0);
  const raw = attachment.lookup(PDFName.of("EF")).lookup(PDFName.of("F"));
  assert(raw instanceof PDFRawStream);
  assert.equal(raw.dict.has(PDFName.of("Filter")), false);
  assert.equal(hash(raw.getContents()), hash(wacz));
});
