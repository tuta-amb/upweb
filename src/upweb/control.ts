import {
  arena,
  blockPayload,
  checkSize,
  isChannelRef,
  isID,
} from "./arena.mjs";
import { BACKUP_DEFAULTS, BACKUP_STALE } from "./backup.mjs";
import { credentialID } from "./credential.mjs";
import { embedArchive } from "./pdf.mjs";
import { setupChannelPicker } from "./channel-picker";
import { armNativeCaptureUpload } from "./upload-network";
import { guardUploadRedirects, putAsset } from "./upload-transport";

const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id)! as T;
const input = (id: string) => $<HTMLInputElement>(id);
const tab = Number(new URLSearchParams(location.search).get("tab"));
const debuggee = { tabId: tab };
const TRANSFER_QUIET_MS = 2_000;
const byteNumber = new Intl.NumberFormat();
const byteCount = (loaded: number, total: number) =>
  `${byteNumber.format(loaded)} / ${byteNumber.format(total)} bytes`;
const PROCESSING_WINDOW_MS = 30_000;
const PROCESSING_POLL_MS = 2_000;
const decoder = (data: string): Uint8Array =>
  (
    Uint8Array as Uint8ArrayConstructor & {
      fromBase64(data: string): Uint8Array;
    }
  ).fromBase64(data);
const css = `
  @media screen, print {
    html { scroll-behavior: auto !important; }
    :where(article, main) { min-inline-size: 0 !important; overflow-wrap: anywhere; }
    :where(article img, main img, article video, main video) { max-inline-size: 100%; }
  }
  @media print {
    html, body { overflow: visible !important; block-size: auto !important; }
    :where(article, main) { max-inline-size: none !important; inline-size: auto !important; overflow: visible !important; }
    :where(nav, [role="navigation"], [role="banner"], [role="dialog"], [aria-modal="true"], [role="complementary"]) { display: none !important; }
    * { position: static !important; }
    :where(h1, h2, h3, h4) { break-after: avoid; }
    :where(p, li) { orphans: 3; widows: 3; }
    pre { white-space: pre-wrap !important; }
  }
`;
const cssInjection = { target: { tabId: tab }, css, origin: "USER" };
const coverScrollbarCSS = {
  target: { tabId: tab, allFrames: true },
  css: `
    * { scrollbar-width: none !important; }
    *::-webkit-scrollbar { display: none !important; }
  `,
  origin: "USER" as const,
};
let source: { title: string; url: string; domain: string };
let cover: Blob | undefined;
let pdf: Uint8Array | undefined;
let wacz: Uint8Array | undefined;
let packaged: Awaited<ReturnType<typeof embedArchive>> | undefined;
let collection = "";
let injected = false;
let busy = false;
let trackTimer: number | undefined;
let blockID: number | undefined;
let replayLinked = false;
let createUncertain = false;
let reviewed:
  | {
      channelId: number;
      label: string;
      slug: string;
      credential: string;
      silent: boolean;
    }
  | undefined;

function status(text: string, error = false) {
  $("state").textContent = text;
  $("state").toggleAttribute("data-error", error);
}

function bind(id: string, fn: () => Promise<void> | void) {
  const button = $<HTMLButtonElement>(id);
  button.onclick = async () => {
    if (busy) return;
    busy = true;
    button.disabled = true;
    try {
      await fn();
    } catch (error) {
      status(error instanceof Error ? error.message : String(error), true);
    } finally {
      busy = false;
      button.disabled = false;
    }
  };
}

async function debuggerRun<T>(fn: () => Promise<T>): Promise<T> {
  try {
    await chrome.debugger.attach(debuggee, "1.3");
  } catch {
    throw new Error(
      "Chrome could not attach. Close DevTools on the capture tab, then try again.",
    );
  }
  try {
    return await fn();
  } finally {
    await chrome.debugger.detach(debuggee).catch(() => {});
  }
}

async function checkTab() {
  const current = await chrome.tabs.get(tab);
  if (current.url !== source.url)
    throw new Error("The page changed. Open a new capture for this page.");
}

async function setStyles(enabled: boolean) {
  if (injected === enabled) return;
  await checkTab();
  const method = enabled ? "insertCSS" : "removeCSS";
  await chrome.scripting[method](cssInjection);
  injected = enabled;
}

async function rec(upweb: "start" | "stop" | "status") {
  const result = await chrome.runtime.sendMessage({
    upweb,
    tab,
    coll: collection,
    title: source.title,
  });
  if (!result || result.error)
    throw new Error(result?.error ?? "upweb did not respond.");
  return result;
}

const filename = () =>
  (source.title
    .normalize("NFKD")
    .replace(/[^a-z\d]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90) || "web-archive") + ".pdf";
const cap = () => Number(input("cap").value) * 1_000_000;
const mb = (n: number) => `${(n / 1e6).toFixed(2)} MB`;

function download(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

bind("website", async () => {
  const current = await chrome.tabs.get(tab);
  await chrome.windows.update(current.windowId, { focused: true });
  await chrome.tabs.update(tab, { active: true });
});

bind("cover", async () => {
  if (injected) await setStyles(false);
  await checkTab();
  status("Capturing the 1200 × 1200 cover…");
  const png = await debuggerRun(async () => {
    const send = (method: string, params = {}) =>
      chrome.debugger.sendCommand(debuggee, method, params);
    const [{ documentId, result: position }] =
      await chrome.scripting.executeScript({
        target: { tabId: tab },
        func: () => [window.scrollX, window.scrollY] as const,
      });
    if (!position)
      throw new Error("Chrome could not read the scroll position.");
    const scrollTo = (left: number, top: number) =>
      chrome.scripting.executeScript({
        target: { tabId: tab, documentIds: [documentId] },
        func: (left: number, top: number) =>
          window.scrollTo({ left, top, behavior: "instant" }),
        args: [left, top],
      });
    try {
      await chrome.scripting.insertCSS(coverScrollbarCSS);
      try {
        await send("Emulation.setDeviceMetricsOverride", {
          width: 1200,
          height: 1200,
          deviceScaleFactor: 1,
          mobile: false,
        });
        try {
          await scrollTo(0, 0);
          await send("Runtime.evaluate", {
            expression:
              "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
            awaitPromise: true,
          });
          return (
            await send("Page.captureScreenshot", {
              format: "png",
              fromSurface: true,
              captureBeyondViewport: false,
            })
          ).data as string;
        } finally {
          await send("Emulation.clearDeviceMetricsOverride");
        }
      } finally {
        await chrome.scripting.removeCSS(coverScrollbarCSS);
      }
    } finally {
      // A navigation can remove the original document during capture.
      await scrollTo(position[0], position[1]).catch(() => {});
    }
  });
  cover = new Blob([decoder(png)], { type: "image/png" });
  const link = $<HTMLAnchorElement>("coverPreview");
  if (link.href.startsWith("blob:")) URL.revokeObjectURL(link.href);
  link.href = URL.createObjectURL(cover);
  await setStyles(input("styles").checked);
  $("confirm").hidden = false;
  status("Cover captured. Check the print tweaks and confirm when ready.");
});

input("styles").onchange = async () => {
  if (busy) {
    input("styles").checked = injected;
    return;
  }
  busy = true;
  try {
    await setStyles(input("styles").checked);
    status(injected ? "Automatic tweaks are on." : "Automatic tweaks are off.");
  } catch (error) {
    input("styles").checked = injected;
    status(String(error), true);
  } finally {
    busy = false;
  }
};

bind("print", async () => {
  if (!cover) throw new Error("Capture the cover first.");
  await checkTab();
  status("Printing this version of the page…");
  await setStyles(input("styles").checked);
  pdf = await debuggerRun(async () => {
    const result = await chrome.debugger.sendCommand(
      debuggee,
      "Page.printToPDF",
      {
        printBackground: true,
        preferCSSPageSize: true,
        generateTaggedPDF: true,
        generateDocumentOutline: true,
      },
    );
    return decoder(result.data);
  });
  await setStyles(false);
  status("Starting upweb and reloading the original site…");
  collection = (await rec("start")).coll;
  $("preview").hidden = true;
  $("record").hidden = false;
  status("Recording is on. Capture the pages and interactions you want.");
  trackTimer = window.setInterval(async () => {
    try {
      const { running, pending } = await rec("status");
      $("pending").textContent = running
        ? `${running} recording tab(s) · ${pending} pending request(s)`
        : "Recorder stopped or disconnected. You can still export the capture so far.";
    } catch {
      $("pending").textContent = "Recorder status unavailable.";
    }
  }, 2000);
});

bind("finish", async () => {
  if (!pdf || !collection) throw new Error("No capture is active.");
  status("Stopping recording and exporting WACZ…");
  await rec("stop");
  clearInterval(trackTimer);
  const response = await fetch(
    `./w/api/c/${encodeURIComponent(collection)}/dl?format=wacz&pages=all`,
    { cache: "no-store" },
  );
  if (!response.ok)
    throw new Error(
      `WACZ export returned HTTP ${response.status}. The recording remains in upweb.`,
    );
  wacz = new Uint8Array(await response.arrayBuffer());
  $("record").hidden = true;
  $("results").hidden = false;
  void refreshAreNa();
  await pack();
});

async function pack() {
  if (!pdf || !wacz) return;
  packaged = undefined;
  try {
    checkSize(pdf.length, wacz.length, cap());
  } catch (error) {
    $("bytes").textContent = `PDF ${mb(pdf.length)} + WACZ ${mb(
      wacz.length,
    )}. Both are available locally.`;
    throw error;
  }
  status("Adding the raw WACZ stream to the PDF…");
  packaged = await embedArchive(pdf, wacz);
  checkSize(packaged.bytes.length, 0, cap());
  $("bytes").textContent = `${mb(packaged.bytes.length)} PDF · ${mb(
    packaged.length,
  )} WACZ · starts at byte ${packaged.start.toLocaleString()}`;
  status("Ready to save locally or upload to Are.na.");
}

bind("savePdf", async () => {
  if (!packaged) {
    try {
      await pack();
    } catch (error) {
      if (pdf)
        download(
          new Blob([pdf], { type: "application/pdf" }),
          filename().replace(".pdf", "-without-archive.pdf"),
        );
      throw error;
    }
  }
  if (packaged)
    download(
      new Blob([packaged.bytes], { type: "application/pdf" }),
      filename(),
    );
});
bind("saveWacz", () => {
  if (wacz)
    download(
      new Blob([wacz], { type: "application/wacz" }),
      filename().replace(/pdf$/, "wacz"),
    );
});

async function confirmUpload() {
  if (createUncertain)
    throw new Error(
      "The last create request did not confirm a block ID. Check the destination channel before trying a new capture.",
    );
  const token = await arenaSession();
  const slug = input("channel").value.trim();
  const silent = input("silent").checked;
  if (!token)
    throw new Error("Sign in to Are.na from the upload section first.");
  if (!isChannelRef(slug))
    throw new Error("Enter an Are.na channel slug or ID.");
  const account = arenaForSession(token);
  const credential = await credentialID(token);
  const button = $<HTMLButtonElement>("upload");
  const prefs = {
    upwebChannel: slug,
    upwebCap: cap(),
    upwebSilent: silent,
    upwebStyles: input("styles").checked,
  };
  await chrome.storage.local.set(prefs);
  if (blockID) {
    if (reviewed?.credential !== credential)
      throw new Error(
        "This block was created under a different sign-in. Finish it in Are.na or return to the original sign-in.",
      );
    await finishUpload(account, blockID);
    return;
  }
  if (
    !reviewed ||
    reviewed.slug !== slug ||
    reviewed.credential !== credential ||
    reviewed.silent !== silent
  ) {
    const destination = await account.getChannel(slug);
    if (!isID(destination.id))
      throw new Error("Are.na did not return the destination channel ID.");
    const label = `${destination.title} (${
      destination.visibility ?? "visibility unknown"
    })`;
    reviewed = { channelId: destination.id, label, slug, credential, silent };
    button.textContent = "Confirm upload";
    status(
      `Upload to ${label}? Confirm only if this is the audience you want.`,
    );
    return;
  }
  if (!packaged) await pack();
  if (!packaged || !cover) throw new Error("Prepare a PDF and cover first.");
  const current = await account.getChannel(slug);
  if (
    current.id !== reviewed.channelId ||
    `${current.title} (${current.visibility ?? "visibility unknown"})` !==
      reviewed.label
  ) {
    reviewed = undefined;
    button.textContent = "Review destination";
    throw new Error(
      "The destination changed. Review it again before uploading.",
    );
  }
  const { bytes, start, length } = packaged;
  const progress = $<HTMLProgressElement>("uploadProgress");
  const transfer = $("uploadTransfer");
  const pdfDetail = $("uploadPdfDetail");
  const coverDetail = $("uploadCoverDetail");
  status("Preparing secure upload…");
  pdfDetail.textContent = "Getting upload URLs…";
  coverDetail.textContent = "Getting upload URLs…";
  progress.removeAttribute("value");
  transfer.hidden = false;
  let quietTimer: number | undefined;
  const [value, coverURL] = await (async () => {
    await guardUploadRedirects();
    let nativeUploadReady: Promise<void> | undefined;
    return account.uploadAssets(
      new Blob([bytes], { type: "application/pdf" }),
      cover,
      filename(),
      cap(),
      {
        put: async (...args) => {
          // Both presigned URLs are validated before arming these direct PUTs.
          await (nativeUploadReady ??= armNativeCaptureUpload());
          return putAsset(...args);
        },
        onAssetProgress: ({ kind, loaded, total, confirmed }) => {
          const count = byteCount(loaded, total);
          if (kind === "cover") {
            coverDetail.textContent = `${count} · ${confirmed
              ? "Storage confirmed"
              : loaded === total
                ? "Waiting for storage confirmation…"
                : "Uploading…"}`;
            return;
          }
          window.clearTimeout(quietTimer);
          if (total > 0) progress.max = total;
          if (loaded > 0 || confirmed) progress.value = loaded;
          if (confirmed || loaded === total) {
            pdfDetail.textContent = `${count} · ${confirmed
              ? "Storage confirmed"
              : "Waiting for storage confirmation…"}`;
            return;
          }
          if (loaded > 0) pdfDetail.textContent = count;
          else {
            status("Uploading to Are.na…");
            pdfDetail.textContent = `${count} · Waiting for Chrome's byte count…`;
          }
          quietTimer = window.setTimeout(() => {
            // A stalled callback does not tell us whether S3 has the body.
            progress.removeAttribute("value");
            pdfDetail.textContent = `${count} · No recent byte count from Chrome…`;
          }, TRANSFER_QUIET_MS);
        },
      },
    );
  })().finally(() => {
    window.clearTimeout(quietTimer);
    transfer.hidden = true;
    progress.removeAttribute("value");
  });
  status("Creating the Are.na block…");
  const payload = blockPayload({
    ...source,
    channel: String(reviewed.channelId),
    silent,
    value,
    cover: coverURL,
    start,
    length,
  });
  createUncertain = true;
  const block = await account.createBlock(payload);
  if (!isID(block.id))
    throw new Error(
      "Are.na did not return a block ID. Check the channel before retrying.",
    );
  blockID = block.id;
  createUncertain = false;
  await finishUpload(account, blockID);
}

async function finishUpload(account: ReturnType<typeof arena>, id: number) {
  const button = $("upload");
  if (!replayLinked) {
    button.textContent = "Retry adding replay link";
    status(`Created block ${id}. Adding its replay link…`);
    try {
      await account.linkBlock(id);
      replayLinked = true;
    } catch (error) {
      throw new Error(
        `Block ${id} exists, but setting the replay link failed: ${String(
          error,
        )}. Retry the link without creating a new block.`,
      );
    }
  }

  button.textContent = "Check Are.na upload";
  status(`Checking Are.na block ${id}…`);
  const deadline = AbortSignal.timeout(PROCESSING_WINDOW_MS);
  let block: Awaited<ReturnType<typeof account.getBlock>> | undefined;
  try {
    while (!deadline.aborted) {
      const next = await account.getBlock(id, deadline);
      const wasProcessing = block?.state === "processing";
      block = next;
      if (block.state !== "processing" || block.id !== id) break;
      if (!wasProcessing)
        status(
          `Are.na is still processing block ${id}. Keeping the local capture…`,
        );
      await new Promise((resolve) => setTimeout(resolve, PROCESSING_POLL_MS));
    }
  } catch (error) {
    if (!deadline.aborted) throw error;
  }
  if (!block || (block.id === id && block.state === "processing")) {
    status(
      `Are.na has not confirmed block ${id} yet. The local capture was kept. Use Check Are.na upload to check again.`,
    );
  } else if (
    !packaged ||
    block.id !== id ||
    block.state !== "available" ||
    block.type !== "Attachment" ||
    block.attachment?.content_type !== "application/pdf" ||
    !block.attachment.url ||
    block.metadata?.wacz_start !== packaged.start ||
    block.metadata?.wacz_length !== packaged.length
  ) {
    status(
      `Could not verify the PDF and archive range on block ${id}. The local capture was kept.`,
      true,
    );
  } else {
    try {
      // Remove only this recording, via the same service worker that exported it.
      const response = await fetch(
        `./w/api/c/${encodeURIComponent(collection)}`,
        { method: "DELETE", signal: AbortSignal.timeout(8000) },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      collection = "";
      wacz = undefined;
      $("saveWacz").hidden = true;
      button.hidden = true;
      status(`Saved block ${id}. Local WACZ copy removed.`);
    } catch {
      button.textContent = "Retry local cleanup";
      status(`Saved block ${id}. Could not confirm local cleanup.`, true);
    }
  }
  const link = document.createElement("a");
  link.href = `https://www.are.na/block/${id}`;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = "Open block";
  $("state").append(" ", link);
}
let authRead = 0;
async function arenaSession(rejected = false) {
  const read = ++authRead;
  const signIn = $("arenaSignIn");
  const state = $("arenaAuthState");
  try {
    // Display, suggestions and upload all depend on the same broker read.
    // It still validates a remembered session through the viewer gate.
    const result = await chrome.runtime.sendMessage({ upwebAuth: "read-saved" });
    if (result?.error) throw new Error(result.error);
    const token = (result?.token ?? "") as string;
    if (read === authRead) {
      signIn.hidden = !!token;
      state.textContent = token
        ? "Signed in to Are.na."
        : rejected
          ? "Are.na rejected this sign-in. Sign in again to upload."
          : "Not signed in.";
    }
    return token;
  } catch (error) {
    if (read === authRead) {
      state.textContent = (error as Error).message;
      signIn.hidden = false;
    }
    throw error;
  }
}

function arenaForSession(token: string) {
  return arena(token, fetch, async () => {
    await chrome.runtime
      .sendMessage({
        upwebAuth: "rejected",
        credential: await credentialID(token),
      })
      .catch(() => {});
    await refreshAreNa(true);
  });
}

async function refreshAreNa(rejected = false) {
  // arenaSession already rendered any error; do not replace an API error.
  await arenaSession(rejected).catch(() => {});
}
bind("arenaSignIn", async () => {
  const result = await chrome.runtime.sendMessage({ upwebAuth: "sign-in" });
  if (result?.error) throw new Error(result.error);
  status("Finish signing in on the viewer tab, then return here.");
});
window.addEventListener("focus", () => {
  if (!$("results").hidden) void refreshAreNa();
});

function resetDestinationReview() {
  if (!reviewed || blockID || createUncertain) return;
  reviewed = undefined;
  $("upload").textContent = "Review destination";
  status("Destination settings changed. Review them before uploading.");
}
const closeChannelPicker = setupChannelPicker(
  input("channel"),
  async () => {
    const token = await arenaSession();
    return token ? arenaForSession(token) : undefined;
  },
  input("ownedChannels"),
  $("channelOptions"),
  $("channelHint"),
  resetDestinationReview,
);
input("silent").addEventListener("change", resetDestinationReview);
input("ownedChannels").addEventListener("change", () => {
  void chrome.storage.local
    .set({ upwebOwnedChannels: input("ownedChannels").checked })
    .catch(() => status("Could not save the channel suggestion filter.", true));
});
bind("upload", async () => {
  closeChannelPicker();
  const fields = [input("channel"), input("silent"), input("ownedChannels")];
  for (const field of fields) field.disabled = true;
  try {
    await confirmUpload();
  } finally {
    for (const field of fields) field.disabled = false;
  }
});
bind("prefs", async () => {
  checkSize(0, 0, cap());
  await chrome.storage.local.set({
    upwebCap: cap(),
    upwebStyles: input("styles").checked,
  });
  status("Capture settings saved.");
});

type BackupAction = "auto" | "enable" | "restore" | "forget";

async function requestBackup(action: BackupAction) {
  const result = await chrome.runtime.sendMessage({ upwebBackup: action });
  if (!result) throw new Error("Settings backup did not respond.");
  $("backupForget").hidden = !result.enabled && !result.clearPending;
  $("backupEnable").textContent = result.enabled
    ? "Update settings backup"
    : "Enable settings backup";
  $("backupState").textContent = result.clearPending
    ? "Backup is off. Retry deleting the saved copy when rwp-na is available."
    : result.enabled
      ? "Settings backup is on."
      : "";
  if (
    result.enabled &&
    (await chrome.storage.local.get(BACKUP_STALE))[BACKUP_STALE]
  )
    $("backupState").textContent =
      "Backup is out of date. Update it when rwp-na is available.";
  if (result.error) throw new Error(result.error);
  if (action === "forget") {
    $("backupForget").hidden = true;
    $("backupState").textContent = "Settings backup deleted.";
  }
  if (action === "restore" && !result.restored)
    $("backupState").textContent = "No saved settings found on rwp-na.";
  if (result.restored) $("backupState").textContent = "Settings restored.";
  return !!result.restored;
}

chrome.storage.onChanged.addListener(
  (changes: { [key: string]: { newValue?: unknown } }, area: string) => {
    if (area !== "local" || !changes[BACKUP_STALE]) return;
    $("backupState").textContent = changes[BACKUP_STALE].newValue
      ? "Backup is out of date. Update it when rwp-na is available."
      : "Settings backup is on.";
  },
);

bind("backupEnable", async () => {
  await requestBackup("enable");
});
bind("backupRestore", async () => {
  if (await requestBackup("restore")) {
    await loadPrefs(false);
    resetDestinationReview();
  }
});
bind("backupForget", async () => {
  await requestBackup("forget");
});

async function loadPrefs(includeDestination: boolean) {
  const prefs = await chrome.storage.local.get({
    ...BACKUP_DEFAULTS,
    upwebChannel: "",
  });
  input("ownedChannels").checked = prefs.upwebOwnedChannels;
  input("cap").value = String(prefs.upwebCap / 1e6);
  input("styles").checked = prefs.upwebStyles;
  input("silent").checked = prefs.upwebSilent;
  if (includeDestination) {
    input("channel").value = prefs.upwebChannel;
  }
}

async function init() {
  if (!Number.isSafeInteger(tab) || tab < 1)
    throw new Error("Open upweb from the toolbar on the page to archive.");
  const target = await chrome.tabs.get(tab);
  const url = new URL(target.url ?? "");
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("Only HTTP and HTTPS pages can be captured.");
  source = {
    title: target.title?.trim() || url.hostname,
    url: url.href,
    domain: url.hostname,
  };
  $("title").textContent = source.title;
  $("source").textContent = source.url;
  await chrome.storage.local.setAccessLevel({
    accessLevel: "TRUSTED_CONTEXTS",
  });
  await requestBackup("auto").catch(() => {});
  await loadPrefs(true);
  $("preview").hidden = false;
}
void init().catch((error) => status(String(error), true));
