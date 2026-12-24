import { STRINGS } from "../copy/runtime.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { blockPageURL, channelPageURL, currentProfile, identifyChannel, identifyUserID, listOwnedChannels, resolveChannel, searchArchives } from "../viewer/arena.mjs";
import { openArchive } from "../viewer/archive.mjs";

const capture = {
  id: 123, type: "Attachment", visibility: "private", title: "Private archive",
  attachment: { url: "https://attachments.are.na/123/fixture.pdf?signature=fixture", content_type: "application/pdf" },
  metadata: { upweb_version: 1, wacz_start: 5, wacz_length: 4 },
};

test("Are.na block links are canonical, HTTPS, and numeric-ID only", () => {
  assert.equal(blockPageURL(123), "https://www.are.na/block/123");
  assert.equal(blockPageURL("125"), "https://www.are.na/block/125");
  for (const invalid of [undefined, "0", "0123", "123?token=secret", "https://example.test/123"]) {
    assert.equal(blockPageURL(invalid), null);
  }
});

test("channel input accepts IDs, leading separators, and Are.na channel links only", () => {
  assert.equal(identifyChannel("901"), "901");
  assert.equal(identifyChannel("_-notes"), "_-notes");
  assert.equal(identifyChannel("https://www.are.na/user/_-notes?sort=recent"), "_-notes");
  assert.equal(identifyChannel("https://www.are.na/block/901"), null);
  assert.equal(identifyChannel("https://are.na.example/user/slug"), null);
  assert.equal(identifyChannel("https://user:pass@are.na/user/slug"), null);
  assert.equal(identifyChannel("https://are.na/user/not%2Fa-slug"), null);
});

test("Are.na channel links use the owner-independent web route and only valid channel refs", () => {
  assert.equal(channelPageURL("fixture-_-notes"), "https://www.are.na/channel/fixture-_-notes");
  assert.equal(channelPageURL("90"), "https://www.are.na/channel/90");
  assert.equal(channelPageURL("https://are.na/owner/_-notes?sort=recent"), "https://www.are.na/channel/_-notes");
  for (const invalid of ["", "javascript:alert(1)", "https://example.test/user/_-notes", "https://www.are.na/block/901", "https://www.are.na/user/not%2Fa-slug"])
    assert.equal(channelPageURL(invalid), null);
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
  await assert.rejects(openArchive("123", { ...options, token: undefined }), { message: STRINGS.viewer.archive.thisBlockWasNotFoundOrIs });
  assert.deepEqual(hits, [["https://api.are.na/v3/blocks/123", undefined]]);
});


test("user IDs are validated and compose with the channel filter", async () => {
  for (const value of ["0", "-1", "1e2", "1.2", "one", "9999999999999999", "1&scope=all"])
    assert.equal(identifyUserID(value), null);
  assert.equal(identifyUserID(" 123 "), "123");
  const options = {
    fetcher: async (url) => {
      assert.equal(url.pathname, "/v3/search");
      assert.equal(url.searchParams.get("user_id"), "123");
      assert.equal(url.searchParams.get("channel_id"), "901");
      return Response.json({ data: [] });
    },
  };
  await searchArchives({ query: "", userID: "123", channelID: "901" }, options);
  await assert.rejects(searchArchives({ query: "", userID: "1&scope=all" }, options), /Invalid Are.na user ID/);
});

test("the signed-in profile is verified by /me; avatars come only from recognized HTTPS hosts", async () => {
  const token = "fixture-only";
  let avatar = "https://static.avatars.are.na/31/avatar.jpeg";
  const opts = {
    token,
    fetcher: async (url, request) => {
      assert.equal(url.href, "https://api.are.na/v3/me");
      assert.equal(request.headers.Authorization, `Bearer ${token}`);
      return Response.json({ id: 31, username: "viewer", avatar, email: "not-read@example.test" });
    },
  };
  assert.deepEqual(await currentProfile(opts), { id: "31", username: "viewer", avatar });
  for (const value of ["https://example.test/avatar.jpg", "http://static.avatars.are.na/1.jpg", "https://name@static.avatars.are.na/1.jpg"]) {
    avatar = value;
    assert.equal((await currentProfile(opts)).avatar, null);
  }
  await assert.rejects(currentProfile({ ...opts, token: "" }), /Sign in/);
});

test("own channels include private ones, exclude groups and collaborators, and preserve pagination", async () => {
  const ours = { id: 5, type: "Channel", title: "Private notes", slug: "notes", visibility: "private", owner: { type: "User", id: 31 } };
  const { channels, meta } = await listOwnedChannels({ userID: "31", page: 2 }, {
    token: "fixture-only",
    fetcher: async (url, opts) => {
      assert.equal(url.pathname, "/v3/users/31/contents");
      assert.equal(opts.headers.Authorization, "Bearer fixture-only");
      assert.deepEqual(Object.fromEntries(url.searchParams), { type: "Channel", page: "2", sort: "updated_at_desc", per: "24" });
      return Response.json({
        data: [ours, { ...ours, id: 6, owner: { type: "Group", id: 31 } }, { ...ours, id: 7, owner: { type: "User", id: 32 } }],
        meta: { next_page: 3, prev_page: 1 },
      });
    },
  });
  assert.deepEqual(channels, [{ id: "5", title: "Private notes", slug: "notes", visibility: "private" }]);
  assert.deepEqual(meta, { next_page: 3, prev_page: 1 });
});
