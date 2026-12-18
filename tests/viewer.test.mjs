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
  return {
    hits,
    run: () =>
      openArchive("123", {
        proxy,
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
  await assert.rejects(f.run(), /not an Are.na attachment URL/);
  assert.deepEqual(f.hits, []);
});
