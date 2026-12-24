import { STRINGS } from "../copy/runtime.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { stripArchive } from "../viewer/plain-pdf.mjs";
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


test("plain PDF removes the WACZ bytes and attachment indexes, preserving page data", async () => {
  const src = await PDFDocument.create();
  const page = src.addPage([612, 792]);
  page.drawText("Readable archive page");
  const wacz = new Uint8Array([80, 75, 3, 4, ...new Uint8Array(1200).fill(190)]);
  const { bytes } = await embedArchive(await src.save(), wacz);
  const plain = await stripArchive(bytes, wacz);
  const out = await PDFDocument.load(plain);
  const original = await PDFDocument.load(bytes);
  assert.equal(out.getPageCount(), 1);
  assert.deepEqual(out.getPages()[0].getSize(), original.getPages()[0].getSize());
  const contents = (doc) => doc.getPages()[0].node.Contents().lookup(0).getContents();
  assert.deepEqual(contents(out), contents(original));
  assert.equal(out.catalog.has(PDFName.of("AF")), false);
  assert.equal(out.catalog.lookup(PDFName.of("Names")).has(PDFName.of("EmbeddedFiles")), false);
  assert.equal(Buffer.from(plain).includes(wacz), false);
  assert(plain.length < bytes.length);
  await assert.rejects(stripArchive(bytes, new Uint8Array(wacz.length)), { message: STRINGS.viewer.archive.download.plainPdf.cannotStripArchive });
});
