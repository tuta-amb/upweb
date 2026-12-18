# upweb

An [ArchiveWeb.page](https://github.com/webrecorder/archiveweb.page) fork that saves a readable PDF, a 1200 × 1200 cover, and a replayable WACZ as one Are.na file block. `rwp-na` is the companion Bun app; it uses [ReplayWeb.page](https://replayweb.page/docs/embedding/) without a fork.

AI slop disclaimer: AI-assisted code. Test on a disposable page/channel before relying on it for anything important. Based on ArchiveWeb.page 0.17.3 (`2241bc794c616ed2c8ccf8a841455ba02654da65`); the upstream license and git history are retained. [Original project documentation](https://archiveweb.page/).

## Install and capture

```sh
corepack enable
ELECTRON_SKIP_BINARY_DOWNLOAD=1 yarn install --immutable
yarn build:ext
```

1. In current Chrome, go to `chrome://extensions`, turn on Developer mode, and **Load unpacked** from `dist/ext`. Use your normal Chrome profile so its content blockers remain active.
2. Open a site and click **upweb** in the toolbar, then **Open capture controls**. Once the page looks ready, take the square cover. This happens before readability changes. Preview the cover or retake it if needed.
3. Inspect the original tab with the automatic readability tweaks on or off. Edit in DevTools if you want. Close DevTools without reloading, then explicitly confirm the PDF export. Chrome cannot attach the printing debugger while DevTools is open.
4. The upstream ArchiveWeb.page recorder then reloads the page and records the original site, without the print tweaks. Click and scroll through the pages you want to capture. Stop recording and pack the PDF when done. Pages behind logins or hidden by blockers may not replay completely; don't upload recordings with private session data to public channels.
5. **Save PDF locally** and **Save WACZ locally** don't touch Are.na. To upload, open the Are.na section, enter a WRITE token and channel, review the destination, then confirm. Set the size cap and default readability toggle in Capture settings. Channel and silent mode are remembered after destination review; the token is only persisted if you choose to remember it. Turn that off and review again to remove a saved token. Capture files aren't sent anywhere until you confirm the upload.

### Are.na limits and checks

The [official guide](https://help.are.na/docs/getting-started/blocks/adding-blocks) gives a 25 MB image cap and a 250 MB video cap. It doesn't publish a PDF limit for Premium or Plus Plus. The extension checks the final package against a conservative local cap of **50,000,000 bytes by default**, adjustable in Capture settings, and checks the cover against 25 MB. The configurable ceiling is also a local guardrail, not a vendor promise. If the package is too large, save the separate files or reduce the capture. No live upload was performed during development.

The [v3 block schema](https://api.are.na/v3/openapi.json) supports title, original source URL and title, a custom cover (paid accounts), and scalar block metadata. The extension uses Are.na's [presign and PUT workflow](https://www.are.na/developers/explore/upload/post-presign). It creates one file block with the page title and source URL, hostname as the source title, the square cover, and:

| Metadata key | Meaning |
| --- | --- |
| `upweb_version` | `1` |
| `wacz_start` | Zero-based byte offset in the original PDF attachment |
| `wacz_length` | Number of WACZ bytes |

An HTTP range is `bytes=start-(start+length-1)`. The PDF contains a named `archive.wacz` embedded-file stream with no `/Filter`. The extension checks every byte at the reported offset against the original before upload. It then sets the block description to `View the full web archive in your browser [here](https://rwp-na.stag.lol/#<block ID>)`. Changing/re-exporting the PDF invalidates the recorded offsets. Use the original attachment URL, not a rendered PDF preview.

## Run rwp-na

From the repo root:

```sh
bun viewer/build.mjs
HOST=127.0.0.1 PORT=3000 bun viewer/server.mjs
```

Put it behind HTTPS at `rwp-na.stag.lol`; service workers also work on localhost. Keep this on a dedicated replay origin with no unrelated apps, tokens, or authenticated cookies. The Bun app serves the ReplayWeb.page assets locally. It fetches only unauthenticated, public Are.na blocks, and accepts PDF attachments only from `attachments.are.na`. Private blocks aren't supported by the public viewer. No client token belongs on the server. Source links in recorded pages may still open external sites.

The browser loads a virtual `.wacz` endpoint. The server translates its requests into exact byte ranges on the Are.na PDF. If the CDN responds with `206`, it streams only the requested bytes. If it ignores the Range header and responds with `200` (observed on actual Are.na attachments), the server reads up to the end of the embedded archive and keeps only those WACZ bytes in a bounded, short-lived in-memory cache. That fallback costs the PDF prefix and archive over the wire; it is not a range-only download. The viewer reports missing/private blocks, missing archives, invalid byte offsets and pending attachment processing. DNS and deployment are not part of the repo.

## Verify locally without an upload

```sh
yarn test:upweb
yarn playwright-core install chromium
export UPWEB_OUTPUT="$PWD/dist/evidence"
yarn test:browser
bun viewer/build.mjs
bun tests/viewer-browser.mjs
FIXTURE_CDN=range bun tests/viewer-browser.mjs
qpdf --check "$UPWEB_OUTPUT/embedded.pdf"
```

The browser test runs the real extension against a local test site and saves the cover, PDF, WACZ and byte-range manifest. The Bun test presents that PDF as a fixture Are.na attachment and checks that ReplayWeb.page actually renders the recording when the fixture CDN honors or ignores Range. The tests do not upload or write any real Are.na block.
