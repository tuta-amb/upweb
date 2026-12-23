# Review upweb UI copy

The product copy lives in [`copy/strings.json`](../copy/strings.json). Edit it directly, or use the static editor to see the path, current wording and replacement side by side. The editor shows references to each key and can export a Git patch that touches only the registry. Drafts stay in your browser.

```sh
corepack yarn install --immutable
node copy-review/build.mjs
```

Open `dist/upweb-copy-review.html` or pass a different output path and serve that file. Rebuild it after registry changes. It reads the registry directly; it does not guess what is UI copy by scanning for prose. The only source scan finds references to known keys for context. New keys show up on the next build.

## Adding copy

Name the key by what it does, for example `extension.capture.upload.confirmButton`. In JavaScript and TypeScript, use `STRINGS.extension.capture.upload.confirmButton`. Use `formatCopy(STRINGS.viewer.archive.download.progressBytes, { received, total })` for `$received` and `$total`. In static HTML use `{{copy:viewer.home.intro}}` in text or quoted attributes. Use `$$` for a literal dollar sign in a formatted message, and keep the named fields intact when rewriting it. URLs, IDs, flags, and content from Are.na are not copy. The inherited ArchiveWeb.page UI keeps its existing strings; only the fork's branding and added copy are registered there.

The viewer and extension builds resolve the HTML placeholders and escape them as text. Tests check that every key has a reference, every reference has a key, and named fields match their call sites. For editor exports, preview `git apply --check upweb-copy.patch` and then run `git apply upweb-copy.patch` in your checkout. Read the diff before committing it.

This tool was generated with AI. The patch is tested with Git and the editor is checked in Chromium.
