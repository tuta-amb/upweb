# upweb copy review

Edit viewer and extension copy in the browser. The page shows existing text, its screen or state, the exact source location, and screenshots for common flows. Changes stay in the current browser until you export a Git patch. Nothing changes on the site or in the extension until someone applies the patch and merges it.

```sh
corepack yarn install --immutable
node copy-review/build.mjs
```

Open `dist/upweb-copy-review.html`. You can pass a different output path. It is one static HTML file; no server, login, localization library, or tokens needed. Serve it over HTTP for reliable browser draft storage. Rebuild from the current checkout whenever UI copy changes. The catalog is generated, not maintained as a second set of strings. It scans first-party HTML, TypeScript/JavaScript literals, Lit templates, and the extension manifest, including new files under `viewer/`, `src/ui/`, `src/ext/`, `src/upweb/`, and `static/upweb-*.html`. It excludes Electron, browser chrome, captured sites, third-party libraries, and text supplied by the Are.na API. Rare branch messages have source context even when screenshots are not available.

The scanner recognizes text nodes, common accessibility attributes, and common string-writing patterns. For a new feature, use plain HTML text, a template literal, or a literal in a text/status/error assignment. If copy is assembled in an unfamiliar way, extend `catalog.mjs` and add a case in `tests/copy-review.test.mjs`. Drafts for unchanged copy carry across rebuilds in the same browser; a draft attached to changed source wording does not silently attach to the new wording.

In the editor, keep numbered fields like `⟪1⟫`. They stand for runtime values, not text to replace. Duplicated text is separate when it appears in different places. A few values used as both copy and logic are grouped and patched together. For a downloaded patch:

```sh
git apply --check upweb-copy.patch
git apply upweb-copy.patch
git diff
```

Run `node --test tests/copy-review.test.mjs` for scanner and patch tests, including application with Git. Existing viewer and extension builds are unchanged.

This tool was generated with AI. The patch generator is tested against Git, and the editor is checked in Chromium. Read the diff before applying a patch.
