import { STRINGS, formatCopy } from "../../copy/runtime.mjs";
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
  formatCopy(STRINGS.extension.capture.transferProgressBytes, { sent: byteNumber.format(loaded), total: byteNumber.format(total) });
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
      title: string;
      visibility: string | undefined;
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
      STRINGS.extension.capture.chromeCouldNotAttachCloseDevToolsOn,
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
    throw new Error(STRINGS.extension.capture.thePageChangedOpenANewCapture);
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
    throw new Error(result?.error ?? STRINGS.extension.capture.upwebDidNotRespond);
  return result;
}

const filename = () =>
  (source.title
    .normalize("NFKD")
    .replace(/[^a-z\d]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90) || "web-archive") + ".pdf";
const cap = () => Number(input("cap").value) * 1_000_000;
const mb = (n: number) => formatCopy(STRINGS.extension.capture.sizeMegabytes, { amount: (n / 1e6).toFixed(2) });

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
  status(STRINGS.extension.capture.capturingThe12001200Cover);
  const png = await debuggerRun(async () => {
    const send = (method: string, params = {}) =>
      chrome.debugger.sendCommand(debuggee, method, params);
    const [{ documentId, result: position }] =
      await chrome.scripting.executeScript({
        target: { tabId: tab },
        func: () => [window.scrollX, window.scrollY] as const,
      });
    if (!position)
      throw new Error(STRINGS.extension.capture.chromeCouldNotReadTheScrollPosition);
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
  status(STRINGS.extension.capture.cover.capturedCheckThePrintTweaksAnd);
});

input("styles").onchange = async () => {
  if (busy) {
    input("styles").checked = injected;
    return;
  }
  busy = true;
  try {
    await setStyles(input("styles").checked);
    status(injected ? STRINGS.extension.capture.automaticTweaksAreOn : STRINGS.extension.capture.automaticTweaksAreOff);
  } catch (error) {
    input("styles").checked = injected;
    status(String(error), true);
  } finally {
    busy = false;
  }
};

bind("print", async () => {
  if (!cover) throw new Error(STRINGS.extension.capture.captureTheCoverFirst);
  await checkTab();
  status(STRINGS.extension.capture.printingThisVersionOfThePage);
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
  status(STRINGS.extension.capture.startingUpwebAndReloadingTheOriginalSite);
  collection = (await rec("start")).coll;
  $("preview").hidden = true;
  $("record").hidden = false;
  status(STRINGS.extension.capture.record.ingIsOnCaptureThePagesAnd);
  trackTimer = window.setInterval(async () => {
    try {
      const { running, pending } = await rec("status");
      $("pending").textContent = running
        ? formatCopy(STRINGS.extension.capture.record.pending, { tabs: running, requests: pending })
        : STRINGS.extension.capture.record.erStoppedOrDisconnectedYouCanStill;
    } catch {
      $("pending").textContent = STRINGS.extension.capture.record.erStatusUnavailable;
    }
  }, 2000);
});

bind("finish", async () => {
  if (!pdf || !collection) throw new Error(STRINGS.extension.capture.noCaptureIsActive);
  status(STRINGS.extension.capture.stoppingRecordingAndExportingWACZ);
  await rec("stop");
  clearInterval(trackTimer);
  const response = await fetch(
    `./w/api/c/${encodeURIComponent(collection)}/dl?format=wacz&pages=all`,
    { cache: "no-store" },
  );
  if (!response.ok)
    throw new Error(
      formatCopy(STRINGS.extension.capture.record.exportFailed, { httpStatus: response.status }),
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
    $("bytes").textContent = formatCopy(STRINGS.extension.capture.pack.localSizes, { pdfSize: mb(pdf.length), archiveSize: mb(
      wacz.length,
    ) });
    throw error;
  }
  status(STRINGS.extension.capture.pack.addingTheRawWACZStreamToThe);
  packaged = await embedArchive(pdf, wacz);
  checkSize(packaged.bytes.length, 0, cap());
  $("bytes").textContent = formatCopy(STRINGS.extension.capture.pack.packagedSizes, { pdfSize: mb(packaged.bytes.length), archiveSize: mb(
    packaged.length,
  ), startByte: packaged.start.toLocaleString() });
  status(STRINGS.extension.capture.pack.readyToSaveLocallyOrUploadTo);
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
      STRINGS.extension.capture.upload.theLastCreateRequestDidNotConfirm,
    );
  const token = await arenaSession();
  const slug = input("channel").value.trim();
  const silent = input("silent").checked;
  if (!token)
    throw new Error(STRINGS.extension.capture.upload.signInToAreNaFromTheUpload);
  if (!isChannelRef(slug))
    throw new Error(STRINGS.extension.capture.upload.enterAnAreNaChannelSlugOrID);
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
        STRINGS.extension.capture.upload.thisBlockWasCreatedUnderADifferent,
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
      throw new Error(STRINGS.extension.capture.upload.areNaDidNotReturnTheDestinationChannel);
    const label = formatCopy(STRINGS.extension.capture.upload.destinationLabel, { channel: destination.title, visibility: destination.visibility ?? STRINGS.extension.capture.upload.visibilityUnknown });
    reviewed = { channelId: destination.id, title: destination.title, visibility: destination.visibility, slug, credential, silent };
    button.textContent = STRINGS.extension.capture.upload.confirmButton;
    status(
      formatCopy(STRINGS.extension.capture.upload.confirmAudience, { destination: label }),
    );
    return;
  }
  if (!packaged) await pack();
  if (!packaged || !cover) throw new Error(STRINGS.extension.capture.upload.prepareAPDFAndCoverFirst);
  const current = await account.getChannel(slug);
  if (
    current.id !== reviewed.channelId ||
    current.title !== reviewed.title ||
    current.visibility !== reviewed.visibility
  ) {
    reviewed = undefined;
    button.textContent = STRINGS.extension.capture.upload.reviewDestinationButton;
    throw new Error(
      STRINGS.extension.capture.upload.destinationChanged,
    );
  }
  const { bytes, start, length } = packaged;
  const progress = $<HTMLProgressElement>("uploadProgress");
  const transfer = $("uploadTransfer");
  const pdfDetail = $("uploadPdfDetail");
  const coverDetail = $("uploadCoverDetail");
  status(STRINGS.extension.capture.upload.preparingSecureUpload);
  pdfDetail.textContent = STRINGS.extension.capture.upload.gettingUploadURLs;
  coverDetail.textContent = STRINGS.extension.capture.upload.gettingUploadURLs;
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
            coverDetail.textContent = formatCopy(STRINGS.extension.capture.upload.progressDetail, { bytes: count, status: confirmed
              ? STRINGS.extension.capture.upload.storageConfirmed
              : loaded === total
                ? STRINGS.extension.capture.upload.waitingForStorageConfirmation
                : STRINGS.extension.capture.upload.ing });
            return;
          }
          window.clearTimeout(quietTimer);
          if (total > 0) progress.max = total;
          if (loaded > 0 || confirmed) progress.value = loaded;
          if (confirmed || loaded === total) {
            pdfDetail.textContent = formatCopy(STRINGS.extension.capture.upload.progressDetail, { bytes: count, status: confirmed
              ? STRINGS.extension.capture.upload.storageConfirmed
              : STRINGS.extension.capture.upload.waitingForStorageConfirmation });
            return;
          }
          if (loaded > 0) pdfDetail.textContent = count;
          else {
            status(STRINGS.extension.capture.upload.ingToAreNa);
            pdfDetail.textContent = formatCopy(STRINGS.extension.capture.upload.byteCountWaiting, { count });
          }
          quietTimer = window.setTimeout(() => {
            // A stalled callback does not tell us whether S3 has the body.
            progress.removeAttribute("value");
            pdfDetail.textContent = formatCopy(STRINGS.extension.capture.upload.byteCountStale, { count });
          }, TRANSFER_QUIET_MS);
        },
      },
    );
  })().finally(() => {
    window.clearTimeout(quietTimer);
    transfer.hidden = true;
    progress.removeAttribute("value");
  });
  status(STRINGS.extension.capture.upload.creatingTheAreNaBlock);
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
      STRINGS.extension.capture.upload.areNaDidNotReturnABlockID,
    );
  blockID = block.id;
  createUncertain = false;
  await finishUpload(account, blockID);
}

async function finishUpload(account: ReturnType<typeof arena>, id: number) {
  const button = $("upload");
  if (!replayLinked) {
    button.textContent = STRINGS.extension.capture.upload.retryAddingReplayLink;
    status(formatCopy(STRINGS.extension.capture.upload.addingReplayLink, { blockId: id }));
    try {
      await account.linkBlock(id);
      replayLinked = true;
    } catch (error) {
      throw new Error(
        formatCopy(STRINGS.extension.capture.upload.replayLinkFailed, { blockId: id, error: String(
          error,
        ) }),
      );
    }
  }

  button.textContent = STRINGS.extension.capture.upload.checkAreNaUpload;
  status(formatCopy(STRINGS.extension.capture.upload.checkingBlock, { blockId: id }));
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
          formatCopy(STRINGS.extension.capture.upload.areNaIsStillProcessingBlockValueKeeping, { blockId: id }),
        );
      await new Promise((resolve) => setTimeout(resolve, PROCESSING_POLL_MS));
    }
  } catch (error) {
    if (!deadline.aborted) throw error;
  }
  if (!block || (block.id === id && block.state === "processing")) {
    status(
      formatCopy(STRINGS.extension.capture.upload.areNaHasNotConfirmedBlockValueYet, { blockId: id }),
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
      formatCopy(STRINGS.extension.capture.upload.couldNotVerifyThePDFAndArchive, { blockId: id }),
      true,
    );
  } else {
    try {
      // Remove only this recording, via the same service worker that exported it.
      const response = await fetch(
        `./w/api/c/${encodeURIComponent(collection)}`,
        { method: "DELETE", signal: AbortSignal.timeout(8000) },
      );
      if (!response.ok) throw new Error(formatCopy(STRINGS.extension.capture.upload.httpError, { status: response.status }));
      collection = "";
      wacz = undefined;
      $("saveWacz").hidden = true;
      button.hidden = true;
      status(formatCopy(STRINGS.extension.capture.upload.savedAndCleaned, { blockId: id }));
    } catch {
      button.textContent = STRINGS.extension.capture.upload.retryLocalCleanup;
      status(formatCopy(STRINGS.extension.capture.upload.savedCleanupUnconfirmed, { blockId: id }), true);
    }
  }
  const link = document.createElement("a");
  link.href = `https://www.are.na/block/${id}`;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = STRINGS.extension.capture.upload.openBlockLink;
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
        ? STRINGS.extension.capture.signIn.signedInToAreNa
        : rejected
          ? STRINGS.extension.capture.signIn.areNaRejectedThisSignInSignIn
          : STRINGS.extension.capture.signIn.notSignedIn;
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
  status(STRINGS.extension.capture.finishSigningInOnTheViewerTab);
});
window.addEventListener("focus", () => {
  if (!$("results").hidden) void refreshAreNa();
});

function resetDestinationReview() {
  if (!reviewed || blockID || createUncertain) return;
  reviewed = undefined;
  $("upload").textContent = STRINGS.extension.capture.upload.reviewDestinationButton;
  status(STRINGS.extension.capture.upload.destinationSettingsChangedReviewThemBeforeUploading);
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
    .catch(() => status(STRINGS.extension.capture.couldNotSaveTheChannelSuggestionFilter, true));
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
  status(STRINGS.extension.capture.captureSettingsSaved);
});

type BackupAction = "auto" | "enable" | "restore" | "forget";

async function requestBackup(action: BackupAction) {
  const result = await chrome.runtime.sendMessage({ upwebBackup: action });
  if (!result) throw new Error(STRINGS.extension.capture.settings.backupDidNotRespond);
  $("backupForget").hidden = !result.enabled && !result.clearPending;
  $("backupEnable").textContent = result.enabled
    ? STRINGS.extension.capture.backup.updateSettingsBackup
    : STRINGS.extension.capture.enableSettingsBackup;
  $("backupState").textContent = result.clearPending
    ? STRINGS.extension.capture.backup.isOffRetryDeletingTheSaved
    : result.enabled
      ? STRINGS.extension.capture.settings.backupIsOn
      : "";
  if (
    result.enabled &&
    (await chrome.storage.local.get(BACKUP_STALE))[BACKUP_STALE]
  )
    $("backupState").textContent =
      STRINGS.extension.capture.backup.isOutOfDateUpdateIt;
  if (result.error) throw new Error(result.error);
  if (action === "forget") {
    $("backupForget").hidden = true;
    $("backupState").textContent = STRINGS.extension.capture.settings.backupDeleted;
  }
  if (action === "restore" && !result.restored)
    $("backupState").textContent = STRINGS.extension.capture.backup.noSavedSettingsFoundOnRwpNa;
  if (result.restored) $("backupState").textContent = STRINGS.extension.capture.settings.restored;
  return !!result.restored;
}

chrome.storage.onChanged.addListener(
  (changes: { [key: string]: { newValue?: unknown } }, area: string) => {
    if (area !== "local" || !changes[BACKUP_STALE]) return;
    $("backupState").textContent = changes[BACKUP_STALE].newValue
      ? STRINGS.extension.capture.backup.isOutOfDateUpdateIt
      : STRINGS.extension.capture.settings.backupIsOn;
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
    throw new Error(STRINGS.extension.capture.openUpwebFromTheToolbarOnThe);
  const target = await chrome.tabs.get(tab);
  const url = new URL(target.url ?? "");
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error(STRINGS.extension.capture.onlyHTTPAndHTTPSPagesCanBe);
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
