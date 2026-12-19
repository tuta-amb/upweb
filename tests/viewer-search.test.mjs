import assert from "node:assert/strict";
import test from "node:test";
import { identifyChannel, resolveChannel, searchArchives } from "../viewer/arena.mjs";
import { openArchive } from "../viewer/archive.mjs";

const capture = {
  id: 123, type: "Attachment", visibility: "private", title: "Private archive",
  attachment: { url: "https://attachments.are.na/123/fixture.pdf?signature=fixture", content_type: "application/pdf" },
  metadata: { upweb_version: 1, wacz_start: 5, wacz_length: 4 },
};

test("channel input accepts IDs, leading separators, and Are.na channel links only", () => {
  assert.equal(identifyChannel("901"), "901");
  assert.equal(identifyChannel("_-notes"), "_-notes");
  assert.equal(identifyChannel("https://www.are.na/user/_-notes?sort=recent"), "_-notes");
  assert.equal(identifyChannel("https://www.are.na/block/901"), null);
  assert.equal(identifyChannel("https://are.na.example/user/slug"), null);
  assert.equal(identifyChannel("https://user:pass@are.na/user/slug"), null);
  assert.equal(identifyChannel("https://are.na/user/not%2Fa-slug"), null);
});

test("channel details are separate from the filtered v3 contents search", async () => {
  const hits = [];
  const options = {
    token: "fixture-only",
    fetcher: async (url, options) => {
      hits.push(url);
      assert.equal(url.origin, "https://api.are.na");
      assert.equal(options.headers.Authorization, "Bearer fixture-only");
      assert.equal(options.redirect, "error");
      if (url.pathname === "/v3/channels/_-notes")
        return Response.json({ id: 42, title: "Research notes" });
      return Response.json({
        data: [capture, { ...capture, id: 124, metadata: {} }, { ...capture, id: 125, attachment: { content_type: "image/png" } }],
        meta: { next_page: 4 },
      });
    },
  };
  const channel = await resolveChannel("_-notes", options);
  assert.deepEqual(channel, { id: "42", title: "Research notes" });
  const results = await searchArchives({ query: "index & glossary", channelID: channel.id, sort: "random", scope: "my", page: 3, seed: 778 }, options);
  assert.deepEqual(hits.map((url) => url.pathname), ["/v3/channels/_-notes", "/v3/search"]);
  assert.deepEqual(Object.fromEntries(hits[1].searchParams), {
    query: "index & glossary", type: "Attachment", ext: "pdf", "metadata[upweb_version]": "1",
    sort: "random", scope: "my", page: "3", per: "24", channel_id: "42", seed: "778",
  });
  assert.deepEqual(results, { blocks: [capture], meta: { next_page: 4 } });
});

test("private replay authorizes the API only and uses its CDN URL without credentials or a public mirror", async () => {
  const hits = [];
  const options = {
    token: "fixture-only", proxy: "/arena-attachments/",
    fetcher: async (url, options) => {
      hits.push([String(url), options.headers]);
      assert.equal(options.redirect, "error");
      assert.equal(options.credentials, "omit");
      if (url.hostname === "api.are.na") return Response.json(capture);
      return new Response(Uint8Array.of(80, 75, 3, 4), { status: 206, headers: { "Content-Range": "bytes 5-8/9" } });
    },
  };
  const { archive } = await openArchive("123", options);
  assert.equal(archive.size, 4);
  assert.deepEqual(hits, [
    ["https://api.are.na/v3/blocks/123", { Authorization: "Bearer fixture-only" }],
    [capture.attachment.url, { Range: "bytes=5-8" }],
  ]);
  hits.length = 0;
  await assert.rejects(openArchive("123", { ...options, token: undefined }), /not public/);
  assert.deepEqual(hits, [["https://api.are.na/v3/blocks/123", undefined]]);
});
