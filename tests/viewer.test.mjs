import { STRINGS } from "../copy/runtime.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { openArchive } from "../viewer/archive.mjs";

const filename = "ab".repeat(16) + ".pdf";
const cdn = `https://attachments.are.na/123/${filename}?1796987922`;
const mirror = `/arena-attachments/123/${filename}`;
const pdf = Uint8Array.of(37, 80, 68, 70, 45, 80, 75, 3, 4, 42, 43, 44, 45);
const range = "bytes=5-11";
const partial = (header = "bytes 5-11/13", body = pdf.subarray(5, 12)) =>
  new Response(body, { status: 206, headers: { "Content-Range": header } });

function fixture({ s3, original, url = cdn, proxy = "/arena-attachments/" }) {
  const hits = [];
  const progress = [];
  return {
    hits,
    progress,
    run: () =>
      openArchive("123", {
        proxy,
        onProgress: (state) => progress.push(state),
        fetcher: async (target, { headers, credentials, redirect }) => {
          const key = String(target);
          assert.equal(credentials, "omit");
          assert.equal(redirect, "error");
          if (key === "https://api.are.na/v3/blocks/123") {
            return Response.json({
              visibility: "public",
              type: "Attachment",
              attachment: {
                url,
                file_size: pdf.length,
                content_type: "application/pdf",
              },
              metadata: { upweb_version: 1, wacz_start: 5, wacz_length: 7 },
            });
          }
          hits.push([key, headers.Range]);
          if (key === mirror) return s3();
          assert.equal(key, url);
          return original();
        },
      }),
  };
}

async function verifyArchive(f) {
  const { archive } = await f.run();
  assert.deepEqual(
    new Uint8Array(await archive.arrayBuffer()),
    pdf.subarray(5, 12),
  );
}

test("prefers exact S3 ranges via the optional mount and strips the CDN query", async () => {
  const f = fixture({ s3: partial });
  await verifyArchive(f);
  assert.deepEqual(f.hits, [[mirror, range]]);
});

for (const [name, s3] of [
  ["ignores Range", () => new Response(pdf)],
  ["returns the wrong range", () => partial("bytes 4-10/13")],
  ["returns corrupt bytes", () => partial(undefined, pdf.subarray(0, 7))],
  [
    "is unreachable",
    () => {
      throw new TypeError("unreachable");
    },
  ],
]) {
  test(`uses the CDN 200 when the S3 mount ${name}`, async () => {
    const f = fixture({ s3, original: () => new Response(pdf) });
    await verifyArchive(f);
    assert.deepEqual(f.hits, [
      [mirror, range],
      [cdn, range],
    ]);
  });
}

test("uses CDN 206 directly with no mount configured", async () => {
  const f = fixture({ proxy: "", original: partial });
  await verifyArchive(f);
  assert.deepEqual(f.hits, [[cdn, range]]);
});

test("does not try the mount for an unknown attachment key shape", async () => {
  const url = "https://attachments.are.na/123/export.pdf?4";
  const f = fixture({ url, original: partial });
  await verifyArchive(f);
  assert.deepEqual(f.hits, [[url, range]]);
});

test("rejects image URLs before making an attachment request", async () => {
  const f = fixture({ url: "https://images.are.na/123/cover.jpg" });
  await assert.rejects(f.run(), { message: STRINGS.viewer.archive.thisIsNotAnAreNaAttachmentURL });
  assert.deepEqual(f.hits, []);
});

function chunked(parts, init) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  }), init);
}

test("reports exact byte progress for a ranged response without Content-Length", async () => {
  const f = fixture({ proxy: "", original: () => chunked(
    [pdf.subarray(5, 9), pdf.subarray(9, 12)],
    { status: 206, headers: { "Content-Range": "bytes 5-11/13" } },
  ) });
  await verifyArchive(f);
  assert.deepEqual(f.progress, [
    { phase: "block" }, { phase: "connect" },
    ...[0, 4, 7].map((received) => ({ phase: "download", received, total: 7 })),
  ]);
});

test("counts the PDF prefix but not its tail when the CDN ignores Range", async () => {
  const f = fixture({ proxy: "", original: () => chunked(
    [pdf.subarray(0, 3), pdf.subarray(3, 9), pdf.subarray(9)],
    { headers: { "Content-Length": String(pdf.length) } },
  ) });
  await verifyArchive(f);
  assert.deepEqual(f.progress, [
    { phase: "block" }, { phase: "connect" },
    ...[0, 3, 9, 12].map((received) => ({ phase: "download", received, total: 12 })),
  ]);
});

test("resets progress when a failed mirror download falls back to the CDN", async () => {
  const f = fixture({ s3: () => partial(undefined, pdf.subarray(5, 9)), original: partial });
  await verifyArchive(f);
  assert.deepEqual(f.progress, [
    { phase: "block" }, { phase: "connect" },
    { phase: "download", received: 0, total: 7 },
    { phase: "download", received: 4, total: 7 },
    { phase: "retry" },
    { phase: "download", received: 0, total: 7 },
    { phase: "download", received: 7, total: 7 },
  ]);
});
