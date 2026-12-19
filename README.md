# upweb

An [ArchiveWeb.page](https://github.com/webrecorder/archiveweb.page) fork that saves a readable PDF, a 1200 × 1200 cover, and a replayable WACZ as one Are.na file block. `rwp-na` is the companion static site; it uses [ReplayWeb.page](https://replayweb.page/docs/embedding/) without a fork.

AI slop disclaimer: AI-assisted code. Test on a disposable page/channel before relying on it for anything important. Based on ArchiveWeb.page 0.17.3 (`2241bc794c616ed2c8ccf8a841455ba02654da65`); the upstream license and git history are retained. [Original project documentation](https://archiveweb.page/).

## Install and capture

```sh
corepack enable
ELECTRON_SKIP_BINARY_DOWNLOAD=1 yarn install --immutable
yarn build:ext
```

1. In current Chrome, go to `chrome://extensions`, turn on Developer mode, and **Load unpacked** from `dist/ext`. Use your normal Chrome profile so its content blockers remain active.
2. Open a site and click **upweb** in the toolbar, then **Open capture controls**. Once the page looks ready, take the square cover. The cover starts at the top of the page before readability changes. upweb hides scrollbars for the shot, then returns you to where you were. Preview the cover or retake it if needed.
3. Inspect the original tab with the automatic readability tweaks on or off. Edit in DevTools if you want. Close DevTools without reloading, then explicitly confirm the PDF export. Chrome cannot attach the printing debugger while DevTools is open.
4. The upstream ArchiveWeb.page recorder then reloads the page and records the original site, without the print tweaks. Click and scroll through the pages you want to capture. Stop recording and pack the PDF when done. Pages behind logins or hidden by blockers may not replay completely; don't upload recordings with private session data to public channels.
5. **Save PDF locally** and **Save WACZ locally** don't touch Are.na. To upload, open the Are.na section, enter a WRITE token, then search for the destination channel by name or enter its slug or ID. Your channels appear first, including private ones; site-wide search requires Are.na Premium. Turn on **Only my channels** to limit suggestions to channels the token’s account owns. It starts off and upweb remembers your choice. You can still enter any destination slug or ID manually. Review the destination, then confirm. Set the size cap and default readability toggle in Capture settings. Channel and silent mode are remembered after destination review; the token is only persisted if you choose to remember it. Turn that off and review again to remove a saved token. Capture files aren't sent anywhere until you confirm the upload. upweb checks for Are.na processing to finish for up to 30 seconds. If it’s still unconfirmed, the local recording is kept and you can check the same block again. After Are.na reports that the PDF attachment is ready and its WACZ range matches, upweb deletes that capture from extension storage and frees its standalone WACZ export. The packed PDF can still be saved from the capture tab. Local-only saves, failed uploads, and files you already downloaded are unaffected.

### Keep settings across reinstalls

Before you remove the extension, open **Capture settings → Enable settings backup**. Once it says backup is on, upweb mirrors your saved PDF size cap, readability and silent options, and owned-only filter in `rwp-na.stag.lol` site storage in this Chrome profile. The backup is opt-in. Tokens, destinations, and capture files never go into site storage.

When you reinstall in the same profile, keep rwp-na open to restore the settings automatically. If it is not open, click **Restore settings**. The extension can open a short-lived background tab for the backup or restore, so no viewer code change or manual viewer visit is needed. Clearing rwp-na site data deletes the backup. This does not sync across profiles or devices, and you still need to re-enter the token and destination after a reinstall. If a settings change happened offline, use **Update settings backup** after reconnecting and before uninstalling. **Stop and delete backup** removes the website copy, while keeping the extension's local settings.

### Are.na limits and checks

The [official guide](https://help.are.na/docs/getting-started/blocks/adding-blocks) gives a 25 MB image cap and a 250 MB video cap. The extension defaults to **250 MB (250,000,000 bytes)** for packaged PDFs and checks the cover against 25 MB. You can set a lower PDF cap in Capture settings; saved settings are kept. The official guide does not list the PDF cap. If the package is too large, save the separate files or reduce the capture. No live upload was performed during development.

The [v3 block schema](https://api.are.na/v3/openapi.json) supports title, original source URL and title, a custom cover (paid accounts), and scalar block metadata. The extension uses Are.na's [presign and PUT workflow](https://www.are.na/developers/explore/upload/post-presign). It creates one file block with the page title and source URL, hostname as the source title, the square cover, and:

| Metadata key | Meaning |
| --- | --- |
| `upweb_version` | `1` |
| `wacz_start` | Zero-based byte offset in the original PDF attachment |
| `wacz_length` | Number of WACZ bytes |

An HTTP range is `bytes=start-(start+length-1)`. The PDF contains a named `archive.wacz` embedded-file stream with no `/Filter`. The extension checks every byte at the reported offset against the original before upload. It then sets the block description to `View the full web archive in your browser ==[here](https://rwp-na.stag.lol/#<block ID>)==`. Changing/re-exporting the PDF invalidates the recorded offsets. Use the original attachment URL, not a rendered PDF preview.

## Host rwp-na

```sh
bun viewer/build.mjs
```

Serve `dist/viewer/` as static files over HTTPS at `rwp-na.stag.lol` (localhost also works for testing). Bun is only needed to build. Preserve the `replay/` directory and serve `.js` files with a JavaScript MIME type so ReplayWeb.page can register its service worker. Keep the viewer on a dedicated origin with no unrelated apps, tokens, or authenticated cookies. No application server, token, CORS proxy, or SPA rewrite is required. Replay only works with public Are.na blocks, and links in captured pages may open external sites.

The browser fetches the Are.na block, asks for the exact WACZ byte range from `attachment.url`, and opens those bytes locally in ReplayWeb.page. If `attachments.are.na` returns `200` instead of `206`, the browser reads through the WACZ's end, cancels the remaining stream, and keeps only the archive. The PDF prefix must still be transferred in this case. Replay fills the viewport below the viewer toolbar, which shows the WACZ and original PDF sizes. After the archive loads, **Download archive (.wacz)** saves the same local bytes as a standalone file without another PDF request.

### Optional S3 range path

The same public PDFs are available at `https://s3.amazonaws.com/arena-attachments/<block-id>/<hash>.pdf`. S3 returned correct `206` ranges in testing but did not allow cross-origin browser reads. To use S3, optionally add a fixed same-origin reverse-proxy route to the static host's existing proxy:

- Forward `GET /arena-attachments/<block-id>/<hash>.pdf` to the same path on `https://s3.amazonaws.com`. Use the AWS upstream Host/SNI, preserve `Range`, return `206` and `Content-Range` as-is, and forward no cookies or authorization. Limit the route to numeric block IDs and 32-hex-digit PDF names. This is not a general-purpose proxy.
- In the published `index.html`, set `<meta name="upweb-s3-proxy" content="/arena-attachments/" />`. Leave the content empty for a plain static host. The viewer removes the attachment cache-buster when it requests the S3 mirror and falls back to the original CDN URL if the mirror fails or returns an invalid range.

## Verify locally without an upload

```sh
yarn test:upweb
yarn playwright-core install chromium
export UPWEB_OUTPUT="$PWD/dist/evidence"
yarn test:browser
bun viewer/build.mjs
node tests/viewer-browser.mjs
FIXTURE_CDN=range node tests/viewer-browser.mjs
FIXTURE_CDN=failed-mirror node tests/viewer-browser.mjs
qpdf --check "$UPWEB_OUTPUT/embedded.pdf"
```

The browser test runs the real extension against a local test site and saves the cover, PDF, WACZ and byte-range manifest. The static viewer test uses that PDF as a fixture Are.na attachment. It checks byte-exact standalone downloads and full-page ReplayWeb.page rendering with the exact S3 range, direct CDN `200`, and CDN fallback after S3 fails. The tests do not upload or write any real Are.na block.

## Upstream updates

[Sync upstream ArchiveWeb.page](https://github.com/tuta-amb/upweb/actions/workflows/upstream-sync.yaml) checks upstream `main` daily at 8:17 a.m. Eastern and can also be run manually. If there is nothing new, it stops without building. Otherwise it prepares a merge and runs the same extension and viewer CI before pushing the exact tested commit to `main`. The sync run contains both build ZIPs; it does not deploy the viewer. A clean sync never force-pushes or overwrites changes pushed during testing.

A conflict, a workflow/helper change, or a failed check leaves `main` alone and opens a review issue for that upstream commit. The issue links to the run summary and gives the Git steps to reproduce it. Resolve it on a separate branch and open a PR into `main`.
