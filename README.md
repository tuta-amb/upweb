# rwp-na

An [ArchiveWeb.page](https://github.com/webrecorder/archiveweb.page) fork that saves a readable PDF, a 1200 × 1200 cover, and a replayable WACZ as one Are.na file block. The companion rwp-na static viewer uses [ReplayWeb.page](https://replayweb.page/docs/embedding/) without a fork.

AI slop disclaimer: AI-assisted code. Test on a disposable page/channel before relying on it for anything important. Based on ArchiveWeb.page 0.17.3 (`2241bc794c616ed2c8ccf8a841455ba02654da65`); the upstream license and git history are retained. [Original project documentation](https://archiveweb.page/).

## Install and capture

```sh
corepack enable
ELECTRON_SKIP_BINARY_DOWNLOAD=1 yarn install --immutable
yarn build:ext
```

1. In current Chrome, go to `chrome://extensions`, turn on Developer mode, and **Load unpacked** from `dist/ext`. Use your normal Chrome profile so its content blockers remain active.
2. Open a site and click **rwp-na** in the toolbar, then **Open capture controls**. Once the page looks ready, take the square cover. The cover starts at the top of the page before readability changes. rwp-na hides scrollbars for the shot, then returns you to where you were. Preview the cover or retake it if needed.
3. Inspect the original tab with the automatic readability tweaks on or off. Edit in DevTools if you want. Close DevTools without reloading, then explicitly confirm the PDF export. Chrome cannot attach the printing debugger while DevTools is open.
4. The upstream ArchiveWeb.page recorder then reloads the page and records the original site, without the print tweaks. Click and scroll through the pages you want to capture. Stop recording and pack the PDF when done. Pages behind logins or hidden by blockers may not replay completely; don't upload recordings with private session data to public channels.
5. **Save PDF locally** and **Save WACZ locally** don't touch Are.na. To upload, open the Are.na section, choose **Sign in to Are.na**, finish in the viewer tab, then search for the destination channel by name or enter its slug or ID. Your channels appear first, including private ones; site-wide search requires Are.na Premium. Turn on **Only my channels** to limit suggestions to channels your signed-in account owns. It starts off and rwp-na remembers your choice. You can still enter any destination slug or ID manually. Review the destination, then confirm. Set the size cap and default readability toggle in Capture settings. Channel and silent mode are remembered after destination review. Sign-in is shared with the viewer and is remembered only if you opt in there. Capture files aren't sent anywhere until you confirm the upload. The upload bar measures bytes sent for the PDF and cover together. At 100%, rwp-na still waits for storage to accept both files. It then checks for Are.na processing to finish for up to 30 seconds. If it’s still unconfirmed, the local recording is kept and you can check the same block again. After Are.na reports that the PDF attachment is ready and its WACZ range matches, rwp-na deletes that capture from extension storage and frees its standalone WACZ export. The packed PDF can still be saved from the capture tab. Local-only saves, failed uploads, and files you already downloaded are unaffected.

### Keep settings across reinstalls

Before you remove the extension, open **Capture settings → Enable settings backup**. Once it says backup is on, rwp-na mirrors your saved PDF size cap, readability and silent options, and owned-only filter in `rwp-na.stag.lol` site storage in this Chrome profile. The backup is opt-in. This backup never includes OAuth credentials, destinations, or capture files. OAuth sign-in has a separate opt-in, described below.

When you reinstall in the same profile, keep rwp-na open to restore the settings automatically. If it is not open, click **Restore settings**. The extension can open a short-lived background tab for the backup or restore, so no viewer code change or manual viewer visit is needed. Clearing rwp-na site data deletes the backup. This does not sync across profiles or devices, and you still need to re-enter the destination after a reinstall. A remembered Are.na sign-in can be picked up again from the same viewer site data. If a settings change happened offline, use **Update settings backup** after reconnecting and before uninstalling. **Stop and delete backup** removes the website copy, while keeping the extension's local settings.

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

Serve `dist/viewer/` over HTTPS at `rwp-na.stag.lol` (localhost also works for testing). Bun is only needed to build. Preserve the `isolated-replay/` directory and serve `.js` files with a JavaScript MIME type so ReplayWeb.page can register its service worker. Replace the old deployment. Its original `replay/` assets are no longer used; keep the two retirement scripts the build puts there. Keep the viewer on a dedicated origin with no unrelated apps or injected scripts. No application server is needed. OAuth needs the `/oauth` rewrite below.

- Open public blocks by Are.na URL or numeric ID. To open private blocks, choose **Sign in to Are.na** and authorize an account that can see them. Are.na asks for write access so the same account can upload from the extension. By default sign-in stays in the viewer tab and ends when you reload or close it. The access token goes only to `https://api.are.na`, never to the CDN, replay host, or a URL. For private files, the viewer uses the attachment URL returned by the authenticated API and skips the public S3 mirror. Replay depends on that URL being readable by the browser.
- **Search** and **Channel** both use [Are.na v3 search](https://www.are.na/developers/explore/search) with the rwp-na PDF metadata filter. Search needs an Are.na Premium account and sign-in. Channels accept a URL, slug, or numeric ID. Both views also accept an optional numeric Are.na user ID to search for archives added by that user. The same search terms, scope, sorting, and pagination are available in both views. The API does not support the channel owner's manual sort order in search.
- **Download archive (.wacz)** saves the exact archive byte slice. If `attachments.are.na` returns `200` instead of `206`, the browser reads through the WACZ's end and cancels the remaining stream. The PDF prefix must still be transferred in this case.
- After sign-in the viewer checks `/v3/me` and shows the account username and avatar. **My channels** lists the signed-in account's own channels, including private channels it can access. Select a channel to search for rwp-na archives in it. The channel list and archive search are separate requests.

### Full replay on a separate origin

The production viewer ZIP is configured for `https://sandbox-rwp-na.stag.lol/`. Serve **`dist/viewer-replay-host/` at that separate HTTPS origin's root**, with no private applications, credentials, or cookies there. The replay-host ZIP accepts the archive only from `https://rwp-na.stag.lol`. To use a different pair, update `upweb-replay-host` in the viewer's `index.html` and `upweb-viewer-origin` in the replay host's `index.html`. Do not mount the separate replay host under a path on the viewer's origin. The viewer sends only the already-fetched WACZ bytes and captured page URL to that frame, not the token. Links inside captured pages may open external sites.

For a standalone viewer instead, set `upweb-replay-host` to an empty string. The viewer opens an opaque-origin HTML preview where captured styles, images and scripts may not load, and still offers the original WACZ.

The replay host's Pages `_headers` file allows framing only from `https://rwp-na.stag.lol` with `Content-Security-Policy: frame-ancestors` and removes Pages-side `X-Frame-Options`. If the custom domain adds `X-Frame-Options: SAMEORIGIN` at the edge, exclude the replay hostname from that header rule without changing protection for other hosts. Preserve the `frame-ancestors` policy. On a different host, send the equivalent policy with the intended viewer origin. The main viewer and replay host artifacts are separate on purpose. The static `/player/` fallback also allows its immediate replay-host ancestor so a Firefox-family hard reload can recover when it bypasses the service worker. The outer bridge still accepts only the viewer origin.

### Cloudflare Pages deploys

When a push to `main` changes `viewer/`, the viewer CSS in `static/upweb.css`, or the viewer’s build inputs in `package.json`/`yarn.lock`, GitHub Actions waits for the build and browser tests to pass, then uses Wrangler to publish the replay host (`dist/viewer-replay-host/`) to `stag-sandbox-rwp-na` first, then the viewer (`dist/viewer/`) to `stag-rwp-na`. Both Pages projects must use `main` as their production branch. Set the `CLOUDFLARE_API_TOKEN` repository secret to a token with Cloudflare Pages write access and the `CLOUDFLARE_ACCOUNT_ID` repository variable to the account ID. CI still uploads the build artifacts.

Extension-only pushes, PRs, and manual CI runs do not deploy Pages. The daily ArchiveWeb.page sync runs the extension and viewer build and browser tests on the exact proposed merge commit before pushing it to `main`; it publishes those builds as artifacts in the sync run. Its push uses GitHub’s built-in token and does not trigger a separate run or Pages deploy.

Dependabot checks the pinned `replaywebpage` npm package daily. [Promote ReplayWeb.page updates](https://github.com/tuta-amb/upweb/actions/workflows/replaywebpage-update.yaml) runs daily and can be started manually. It considers only stable patch and minor PRs from Dependabot that change the `replaywebpage` pin and lockfile. It tests the exact proposed merge against current `main`, then pushes that commit and deploys its tested artifacts to both Pages sites. It checks both Cloudflare production deployments and compares their deployed ReplayWeb.page UI and worker files with the tested build. Major, prerelease, mixed, conflicting, and failing updates stay open for review.

If the deploy fails after `main` advances, start the workflow on `main` with `retry_version` set to the exact pin still on `main` and leave `pr_number` at zero. This runs full CI and redeploys the current build without merging anything.

### OAuth callback and optional remembered sign-in

The viewer uses [Are.na's Authorization Code flow with PKCE](https://www.are.na/developers/explore/authentication/post-token). Its public client ID is bundled; there is no client secret. The registered redirect is exactly `https://rwp-na.stag.lol/oauth`. Cloudflare Pages uses the supplied `_redirects` file to rewrite `/oauth` internally to `/` (HTTP 200). Do not target `/index.html` directly: Pages redirects that path to `/`, which changes the callback URL. On another host, set up that rewrite yourself without stripping the query or redirecting to `/`; a callback test in a signed-in browser is still needed after deployment. To host the OAuth-enabled viewer on another origin, register the matching callback and configure the client ID and `upweb-oauth-redirect` for that deployment. The extension is pinned to `rwp-na.stag.lol`.

The viewer source sets `upweb-remember-token` to `enabled` by default, so the **Remember sign-in on this browser** option can appear when the deployment uses the separate replay origin. The viewer replaces the exact legacy `/replay/sw.js` registration with an inert worker, checks that no old replay documents remain open, then removes the registration. If an old replay is still open, close that tab and reload the viewer. Remembered sign-in stays disabled if the check fails or a service worker controls the viewer page. Other registrations and site data are left alone. The account dialog shows whether sign-in is remembered, tab-only, or blocked by the isolation or browser storage check.

Rocket Loader and other injected scripts are not checked by this gate. Scripts injected on the viewer origin can access the page and its site storage, including an opted-in remembered token. Disable injected scripts if you need that isolation; a deployment that leaves Rocket Loader enabled accepts this risk. Keep the replay host on its separate origin and avoid unrelated apps or other injected scripts there, since it receives the archive itself.

The checkbox starts unchecked. If checked, the viewer saves the OAuth token in site storage. In Chrome with rwp-na installed, the extension also saves a copy in `chrome.storage.local`, restricted to trusted extension pages and its worker. The two copies are local to one browser profile. They are not part of the settings backup, Chrome Sync, or any server-side storage. With one copy still available, opening rwp-na or using Are.na in rwp-na restores the other after the viewer passes its replay and service worker checks. The extension may open a short-lived background viewer tab for this. An unchecked sign-in is still tab-only; keep that viewer tab open while uploading.

**Sign out** in the viewer clears both copies when the extension is running. A rejected Are.na token is discarded; to revoke the grant itself, use Are.na account settings. Removing the extension clears its copy. Clearing the viewer's site data clears its copy and any capture preferences backed up there, but rwp-na can restore an opted-in sign-in from its own copy. If both copies are removed before either is restored (for example, Chrome clears site data on exit and then you remove rwp-na before opening the viewer), sign in again. No Chrome data-clearing policy is changed.

### Optional S3 range path

The same public PDFs are available at `https://s3.amazonaws.com/arena-attachments/<block-id>/<hash>.pdf`. S3 returned correct `206` ranges in testing but did not allow cross-origin browser reads. To use S3, optionally add a fixed same-origin reverse-proxy route to the static host's existing proxy:

- Forward `GET /arena-attachments/<block-id>/<hash>.pdf` to the same path on `https://s3.amazonaws.com`. Use the AWS upstream Host/SNI, preserve `Range`, return `206` and `Content-Range` as-is, and forward no cookies or authorization. Limit the route to numeric block IDs and 32-hex-digit PDF names. This is not a general-purpose proxy.
- In the published `index.html`, set `<meta name="upweb-s3-proxy" content="/arena-attachments/" />`. Leave the content empty for a plain static host. The viewer removes the attachment cache-buster when it requests the S3 mirror and falls back to the original CDN URL if the mirror fails or returns an invalid range.

## Verify locally without an upload

```sh
yarn test:rwp-na
yarn playwright-core install chromium
export UPWEB_OUTPUT="$PWD/dist/evidence"
yarn test:browser
bun viewer/build.mjs
node tests/viewer-browser.mjs
FIXTURE_CDN=range node tests/viewer-browser.mjs
FIXTURE_CDN=failed-mirror node tests/viewer-browser.mjs
FIXTURE_CDN=split node tests/viewer-browser.mjs
qpdf --check "$UPWEB_OUTPUT/embedded.pdf"
```

The browser test runs the real extension against a local test site and saves the cover, PDF, WACZ and byte-range manifest. The static viewer test uses that PDF as a fixture Are.na attachment. It checks byte-exact downloads through the direct CDN and optional S3 mount, authenticated search and private channel fixtures, opaque preview isolation, captured CSS and JavaScript replay on a separate origin, and the OAuth/opt-in/sign-out flow across refresh. The reinstall test also checks viewer-to-extension sign-in and the extension’s sign-in button end to end with a mock Are.na provider. The tests do not use a real Are.na token or upload any real block.

## Upstream updates

[Sync upstream ArchiveWeb.page](https://github.com/tuta-amb/upweb/actions/workflows/upstream-sync.yaml) checks upstream `main` daily at 8:17 a.m. Eastern and can also be run manually. If there is nothing new, it stops without building. Otherwise it prepares a merge and runs the same extension and viewer CI before pushing the exact tested commit to `main`. The sync run contains the extension, viewer, and separate replay host ZIPs; it does not deploy the viewer. A clean sync never force-pushes or overwrites changes pushed during testing.

A conflict, a workflow/helper change, or a failed check leaves `main` alone and opens a review issue for that upstream commit. The issue links to the run summary and gives the Git steps to reproduce it. Resolve it on a separate branch and open a PR into `main`.

### Review UI copy

Run `node copy-review/build.mjs` after installing dependencies and open `dist/upweb-copy-review.html`. See [copy review](copy-review/README.md) for details.
