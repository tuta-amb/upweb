import { STRINGS, formatCopy } from "../copy/runtime.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import {
  arena,
  blockPayload,
  checkSize,
  isChannelRef,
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

test("channel refs accept slugs with leading separators without accepting URL paths", () => {
  assert.deepEqual(blockPayload({ channel: "_-bs" }).channel_ids, ["_-bs"]);
  assert.deepEqual(blockPayload({ channel: "7" }).channel_ids, [7]);
  for (const ref of ["", "../bs", "bs?x", "my channel", "a".repeat(241)])
    assert.equal(isChannelRef(ref), false, ref);
});

const own = { type: "User", id: 31, name: "Fixture user" };
const other = { type: "Group", id: 31, name: "Same numeric ID" };
const channel = (id, slug, title, owner, visibility = "public") => ({
  id,
  slug,
  title,
  owner,
  visibility,
  type: "Channel",
  state: "available",
});

test("channel suggestions prioritize owned private matches across pages and deduplicate search results", async () => {
  const mine = channel(7, "_-ecru-archives", "Écru Archives", own, "private");
  const theirs = channel(8, "other-archive", "Other Archive", other);
  const remoteOwned = channel(9, "remote-archive", "Remote Archive", own);
  const meURLs = [];
  const api = arena("fixture-secret", async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    assert.equal(init.method, "GET");
    assert.equal(init.headers.Authorization, "Bearer fixture-secret");
    if (pathname === "/v3/me") {
      meURLs.push(url);
      return Response.json(own);
    }
    if (pathname === "/v3/users/31/contents") {
      assert.equal(searchParams.get("type"), "Channel");
      return searchParams.get("page") === "1"
        ? Response.json({
            data: [theirs, { ...mine, state: "deleted" }],
            meta: { next_page: 2 },
          })
        : Response.json({ data: [mine], meta: { next_page: null } });
    }
    assert.equal(pathname, "/v3/search");
    assert.equal(searchParams.get("type"), "Channel");
    assert.equal(searchParams.get("query"), "ecru arch");
    return Response.json({ data: [theirs, remoteOwned, mine, theirs] });
  });
  const { items, premiumSearchUnavailable } =
    await api.suggestChannels("ecru arch");
  assert.equal(premiumSearchUnavailable, false);
  assert.deepEqual(
    items.map(({ slug, owned }) => [slug, owned]),
    [
      ["_-ecru-archives", true],
      ["remote-archive", true],
      ["other-archive", false],
    ],
  );
  assert.equal(items[0].visibility, "private");
  await api.suggestChannels("");
  assert.equal(meURLs.length, 1);
});

test("owned-only suggestions skip site-wide search and exclude group and collaborator channels", async () => {
  const mine = channel(7, "_-bs", "BS", own, "private");
  const group = channel(8, "group-bs", "Group BS", other);
  const collaborator = channel(9, "other-bs", "Collaborator BS", {
    ...own,
    id: 99,
  });
  let searches = 0;
  const api = arena("fixture-token", async (url) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/me")) return Response.json(own);
    if (pathname.endsWith("/contents"))
      return Response.json({ data: [mine, group, collaborator] });
    assert.equal(pathname, "/v3/search");
    searches++;
    return Response.json({ data: [group, collaborator] });
  });
  const filtered = await api.suggestChannels("_-bs", { ownedOnly: true });
  assert.deepEqual(
    filtered.items.map(({ slug }) => slug),
    ["_-bs"],
  );
  assert.equal(filtered.premiumSearchUnavailable, false);
  assert.equal(searches, 0);
  const all = await api.suggestChannels("bs", { ownedOnly: false });
  assert.deepEqual(
    all.items.map(({ slug }) => slug),
    ["_-bs", "group-bs", "other-bs"],
  );
  assert.equal(searches, 1);
});

test("owned suggestions still work if site-wide search rejects a non-Premium account", async () => {
  let searches = 0;
  const api = arena("fixture-secret", async (url) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/me")) return Response.json(own);
    if (pathname.endsWith("/contents"))
      return Response.json({
        data: [channel(4, "documents", "Documents", own)],
      });
    assert.equal(pathname, "/v3/search");
    searches++;
    return new Response(null, { status: 403 });
  });
  const suggestions = await api.suggestChannels("doc");
  assert.equal(suggestions.premiumSearchUnavailable, true);
  assert.equal(suggestions.items[0].slug, "documents");
  assert.deepEqual(await api.suggestChannels("no match"), {
    items: [],
    premiumSearchUnavailable: true,
  });
  assert.equal(searches, 1);
});

const uploadFixture = (mutate = (files) => files) =>
  arena("test-token", async (url, init) => {
    assert.ok(String(url).endsWith("/uploads/presign"));
    return Response.json({
      files: mutate(
        JSON.parse(init.body).files.map(({ content_type }, i) => ({
          upload_url: `https://s3.amazonaws.com/arena_images-temp/uploads/fixture-${i}?signed=1`,
          key: `uploads/fixture-${i}`,
          content_type,
        })),
      ),
    });
  });
const testPdf = new Blob([new Uint8Array(90)], { type: "application/pdf" });
const testCover = new Blob([new Uint8Array(10)], { type: "image/png" });

test("keeps PDF and cover byte counts separate from storage confirmation", async () => {
  const progress = [];
  const pending = [];
  let bothStarted;
  const started = new Promise((resolve) => {
    bothStarted = resolve;
  });
  const staged = uploadFixture().uploadAssets(
    testPdf,
    testCover,
    "file.pdf",
    100,
    {
      onAssetProgress: ({ kind, loaded, total, confirmed }) =>
        progress.push([kind, loaded, total, confirmed]),
      put: (url, body, signal, report) =>
        new Promise((resolve) => {
          pending.push({ report, resolve });
          if (pending.length === 2) bothStarted();
        }),
    },
  );
  let done = false;
  void staged.then(() => {
    done = true;
  });
  await started;
  pending[1].report(10);
  pending[1].resolve(200);
  await Promise.resolve();
  assert.deepEqual(progress, [
    ["pdf", 0, 90, false],
    ["cover", 0, 10, false],
    ["cover", 10, 10, false],
    ["cover", 10, 10, true],
  ]);
  pending[0].report(30);
  pending[0].report(28);
  pending[0].report(NaN);
  pending[0].report(92);
  assert.deepEqual(progress.slice(4), [
    ["pdf", 30, 90, false],
    ["pdf", 90, 90, false],
  ]);
  assert.equal(
    done,
    false,
    "100% does not mean storage has accepted both files",
  );
  pending[0].resolve(200);
  const [pdf, cover] = await staged;
  assert.deepEqual(progress.at(-1), ["pdf", 90, 90, true]);
  assert.match(pdf, /fixture-0$/);
  assert.match(cover, /fixture-1$/);
});

test("validates the entire presigned pair before sending bytes and cancels its sibling on failure", async () => {
  await assert.rejects(
    uploadFixture((files) => {
      files[1].upload_url = "https://unexpected.invalid/bucket/file";
      return files;
    }).uploadAssets(testPdf, testCover, "file.pdf", 100, {
      put: () => assert.fail("No PUT should start if either URL is unsafe"),
    }),
    /unexpected upload host/,
  );
  let cancelled = false;
  await assert.rejects(
    uploadFixture().uploadAssets(testPdf, testCover, "file.pdf", 100, {
      put: (url, body, signal) =>
        body === testCover
          ? Promise.resolve(403)
          : new Promise((_, reject) => {
              signal.addEventListener("abort", () => {
                cancelled = true;
                reject(signal.reason);
              });
            }),
    }),
    { message: formatCopy(STRINGS.extension.capture.areNa.storageRejected, { file: "cover.png", status: 403 }) },
  );
  assert.equal(cancelled, true);
});
