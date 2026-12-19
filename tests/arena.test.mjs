import assert from "node:assert/strict";
import test from "node:test";
import {
  arena,
  blockPayload,
  checkSize,
  replayDescription,
} from "../src/upweb/arena.mjs";

test("creates a file block with custom metadata and updates its description separately", async () => {
  const calls = [];
  const api = arena("fixture-secret", async (url, init) => {
    const href = String(url),
      body =
        init.body instanceof Blob ? init.body : JSON.parse(init.body ?? "{}");
    calls.push({
      href,
      method: init.method,
      body,
      auth: init.headers.Authorization,
    });
    if (href.endsWith("/uploads/presign"))
      return Response.json({
        files: body.files.map(({ filename, content_type }) => ({
          upload_url: `https://s3.amazonaws.com/arena_images-temp/uploads/test/${filename}?signature=fixture`,
          key: `uploads/test/${filename}`,
          content_type,
        })),
      });
    if (!href.startsWith("https://api.are.na/")) return new Response();
    return Response.json({ id: 314 });
  });
  const [value, cover] = await api.uploadAssets(
    new Blob(["pdf"], { type: "application/pdf" }),
    new Blob(["png"], { type: "image/png" }),
    "file.pdf",
    3000,
  );
  const block = await api.createBlock(
    blockPayload({
      value,
      cover,
      title: "Example",
      url: "https://example.com/path",
      domain: "example.com",
      channel: "7",
      silent: true,
      start: 12,
      length: 34,
    }),
  );
  await api.linkBlock(block.id);
  assert.deepEqual(
    calls.map(({ method }) => method),
    ["POST", "PUT", "PUT", "POST", "PUT"],
  );
  assert.equal(calls[1].auth, undefined);
  assert.equal(calls[2].auth, undefined);
  assert.equal(
    calls[3].body.value,
    "https://s3.amazonaws.com/arena_images-temp/uploads/test/file.pdf",
  );
  assert.equal(
    calls[3].body.cover_url,
    "https://s3.amazonaws.com/arena_images-temp/uploads/test/cover.png",
  );
  assert.equal(calls[3].body.original_source_url, "https://example.com/path");
  assert.equal(calls[3].body.original_source_title, "example.com");
  assert.deepEqual(calls[3].body.channel_ids, [7]);
  assert.deepEqual(calls[3].body.metadata, {
    upweb_version: 1,
    wacz_start: 12,
    wacz_length: 34,
  });
  assert.equal(
    calls[4].body.description,
    "View the full web archive in your browser ==[here](https://rwp-na.stag.lol/#314)==",
  );
  assert.equal(calls[4].body.description, replayDescription(314));
  assert.throws(() => checkSize(1000, 2001, 3000), /exceeds/);
});
