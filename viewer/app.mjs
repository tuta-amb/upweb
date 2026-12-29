import { STRINGS, formatCopy } from "../copy/runtime.mjs";
import { beginOAuth, consumeCallback, exchangeCode, SAVED_KEY, validToken } from "./auth.mjs";
import { SITE_SESSION, SESSION_CHANGED, SESSION_SYNCED, readSession } from "./remembered.mjs";
import { credentialID } from "../src/upweb/credential.mjs";
import { openArchive } from "./archive.mjs";
import { blockPageURL, currentProfile, identifyChannel } from "./arena.mjs";
import { browse, browseState, clearBrowseResults } from "./browse.mjs";
import { bridgeURL, mountCrossOrigin, mountReplay } from "./replay.mjs";
import { legacyReplayIssue } from "./legacy-replay.mjs";

const $ = (id) => document.getElementById(id);
const isID = (value) => /^[1-9]\d{0,14}$/.test(value);
const proxy = document
  .querySelector('meta[name="upweb-s3-proxy"]')
  ?.content.trim();
const replayHost = document.querySelector('meta[name="upweb-replay-host"]')?.content.trim();
const host = replayHost && bridgeURL(replayHost);
const rememberRequested = document.querySelector('meta[name="upweb-remember-token"]')?.content === "enabled";
const redirect = document.querySelector('meta[name="upweb-oauth-redirect"]')?.content;
const topLevel = window.top === window;
const canSignIn = topLevel && isSecureContext && redirect && new URL(redirect).origin === location.origin;
const tokenDialog = $("token-dialog");
const remember = $("remember-token");
let active, objectURL, accountCheck, token = "", canRemember = false, remembered = false;
let rememberIssue = "", rememberWriteFailed = false, revision;
// Broadcast session invalidation only, never OAuth credentials.
const accounts = topLevel && typeof BroadcastChannel === "function" ? new BroadcastChannel("upweb.oauth.account") : null;
const callback = canSignIn ? consumeCallback(redirect) : undefined;

function tokenError(message = "") {
  $("token-error").textContent = message;
  $("token-error").hidden = !message;
}

function tokenControls() {
  const profile = accountCheck?.profile;
  const button = $("token-button");
  const label = profile ? `@${profile.username}` : token ? STRINGS.viewer.signIn.areNaAccount : STRINGS.shared.areNa.signIn;
  $("token-label").textContent = label;
  if (profile) button.setAttribute("aria-label", formatCopy(STRINGS.viewer.signIn.accountButtonLabel, { account: label }));
  else button.removeAttribute("aria-label");
  const avatar = $("token-avatar");
  if (profile?.avatar) {
    avatar.hidden = false;
    if (avatar.src !== profile.avatar) avatar.src = profile.avatar;
  } else {
    avatar.hidden = true;
    avatar.removeAttribute("src");
  }
  $("my-channels-link").hidden = !token;
  const accountStatus = $("token-profile");
  accountStatus.hidden = !token;
  accountStatus.textContent = !token ? "" : profile
    ? formatCopy(STRINGS.viewer.signIn.accountDetails, { username: profile.username, userId: profile.id })
    : accountCheck?.failed ? STRINGS.viewer.signIn.couldNotVerifyYourAreNaProfile : STRINGS.viewer.signIn.checkingYourAreNaProfile;
  $("token-retry").hidden = !token || !accountCheck?.failed;
  $("token-button").disabled = !canSignIn;
  $("token-clear").hidden = !token && !remembered;
  $("remember-option").hidden = !canRemember;
  const storageStatus = $("remember-status");
  storageStatus.textContent = rememberIssue || (rememberWriteFailed
    ? STRINGS.viewer.signIn.thisBrowserCouldNotSaveTheSign
    : token ? remembered ? STRINGS.viewer.signIn.rememberedOnThisBrowser : STRINGS.viewer.signIn.tabOnlyToStaySignedInCheck : "");
  storageStatus.hidden = !storageStatus.textContent;
  $("token-help").textContent = (STRINGS.viewer.signIn.permission + " ") + (canRemember
    ? STRINGS.viewer.signIn.rememberSignInKeepsALocalCopy
    : STRINGS.viewer.signIn.endsWhenYouReloadOr);
}

$("token-avatar").addEventListener("error", (event) => { event.currentTarget.hidden = true; });

function checkProfile() {
  if (accountCheck?.token === token) return accountCheck.promise;
  accountCheck?.controller.abort();
  accountCheck = undefined;
  if (!token) {
    tokenControls();
    return Promise.resolve(null);
  }
  const check = { token, controller: new AbortController() };
  accountCheck = check;
  check.promise = currentProfile({ token, signal: check.controller.signal, onUnauthorized: rejectToken })
    .then((profile) => {
      if (accountCheck !== check) return null;
      check.profile = profile;
      tokenControls();
      return profile;
    }, () => {
      if (accountCheck === check) {
        check.failed = true;
        tokenControls();
      }
      return null;
    });
  tokenControls();
  return check.promise;
}

const canShareSaved = () => canRemember && !navigator.serviceWorker.controller;
const updateSession = (update) => navigator.locks
  ? navigator.locks.request(SITE_SESSION, update)
  : Promise.resolve().then(update);

function storedSession() {
  const raw = localStorage.getItem(SITE_SESSION);
  if (!raw) return null;
  return readSession(JSON.parse(raw));
}

function writeSession(record) {
  localStorage.setItem(SITE_SESSION, JSON.stringify(record));
  localStorage.removeItem(SAVED_KEY);
  return record;
}

function notifyExtension(wait = false) {
  const id = crypto.randomUUID();
  if (!wait) {
    window.dispatchEvent(new CustomEvent(SESSION_CHANGED, { detail: id }));
    return;
  }
  return new Promise((resolve) => {
    function finish() {
      clearTimeout(timeout);
      window.removeEventListener(SESSION_SYNCED, onSynced);
      resolve();
    }
    const onSynced = (event) => { if (event.detail === id) finish(); };
    const timeout = setTimeout(finish, 2000);
    window.addEventListener(SESSION_SYNCED, onSynced);
    window.dispatchEvent(new CustomEvent(SESSION_CHANGED, { detail: id }));
  });
}

async function initRemember() {
  if (!canSignIn) return;
  try { localStorage.removeItem("upweb.viewer.arenaToken.v1"); } catch { /* legacy storage unavailable */ }
  if (!rememberRequested || !host) {
    rememberIssue = STRINGS.viewer.signIn.rememberingSignInRequiresTheSeparateReplay;
    return;
  }
  if (!navigator.serviceWorker) {
    rememberIssue = STRINGS.viewer.signIn.thisBrowserDoesNotAllowTheService;
    return;
  }
  try {
    rememberIssue = await legacyReplayIssue(navigator.serviceWorker, location.href);
    if (rememberIssue) return;
    const record = await updateSession(() => {
      const current = storedSession();
      const old = localStorage.getItem(SAVED_KEY);
      // Migration is allowed only after the same isolation check as a fresh opt-in.
      if (!current && validToken(old) && !navigator.serviceWorker.controller)
        return writeSession({ kind: "saved", id: crypto.randomUUID(), token: old });
      return current;
    });
    canRemember = true;
    revision = record?.id;
    token = record?.kind === "saved" ? record.token : "";
    remembered = Boolean(token);
  } catch {
    rememberIssue = STRINGS.viewer.signIn.thisBrowserBlockedAccessToTheStorage;
  }
}

function announceStoredChange() {
  accounts?.postMessage("refresh");
  if (canShareSaved()) notifyExtension();
}

function applyToken(value, save = false) {
  rememberWriteFailed = false;
  if (canShareSaved()) {
    try {
      const record = writeSession(save
        ? { kind: "saved", id: crypto.randomUUID(), token: value }
        : { kind: "clear", id: crypto.randomUUID() });
      revision = record.id;
    } catch {
      if (!value || !save) throw new Error(STRINGS.viewer.signIn.couldNotDeleteTheRememberedSignIn);
      rememberWriteFailed = true;
      save = false;
    }
  } else save = false;
  token = value;
  remembered = save;
  announceStoredChange();
}

function rejectToken(rejected) {
  if (token !== rejected || !token) return;
  return updateSession(() => {
    if (token !== rejected) return;
    let message = STRINGS.viewer.signIn.areNaRejectedThisSignInSignIn;
    try {
      // A delayed 401 in one tab must not sign a different, newer account out.
      const current = canShareSaved() ? storedSession() : null;
      if (!current || current.kind === "clear" || current.token === rejected) applyToken("");
      else reconcileAccount();
    } catch (error) { message = error.message; }
    if (token === rejected) {
      token = "";
      remembered = false;
    }
    void load();
    showSignIn(message);
  });
}

function reconcileAccount() {
  if (!canShareSaved()) return;
  let current;
  try { current = storedSession(); } catch { return; }
  if (current?.id === revision) return;
  revision = current?.id;
  token = current?.kind === "saved" ? current.token : "";
  remembered = Boolean(token);
  void load();
}
accounts?.addEventListener("message", ({ data }) => {
  if (data === "refresh") reconcileAccount();
});
window.addEventListener("storage", ({ key }) => {
  if (key === SITE_SESSION || key === null) reconcileAccount();
});

function showSignIn(error) {
  if (!canSignIn) return;
  remember.checked = remembered;
  tokenError(error);
  if (!tokenDialog.open) tokenDialog.showModal();
}
$("token-button").addEventListener("click", () => showSignIn());
$("token-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!canSignIn) return;
  event.submitter.disabled = true;
  try {
    await authReady;
    await beginOAuth(redirect, canShareSaved() && remember.checked, location.hash,
      canShareSaved() ? storedSession()?.id : undefined);
  } catch {
    tokenError(STRINGS.viewer.couldNotStartAreNaSignInCheck);
    event.submitter.disabled = false;
  }
});
$("token-retry").addEventListener("click", () => {
  accountCheck?.controller.abort();
  accountCheck = undefined;
  void load();
});
$("token-cancel").addEventListener("click", () => tokenDialog.close());
$("token-clear").addEventListener("click", async () => {
  const clear = $("token-clear");
  clear.disabled = true;
  try {
    await updateSession(() => applyToken(""));
    void load();
    // Give the installed extension time to discard its mirror before closing
    // the dialog. Without an extension, sign-out still works on the site.
    if (canShareSaved()) await notifyExtension(true);
    tokenDialog.close();
  } catch (error) { tokenError(error.message); }
  finally { clear.disabled = false; }
});

const units = [STRINGS.viewer.bytesUnit, STRINGS.viewer.kilobytesUnit, STRINGS.viewer.megabytesUnit, STRINGS.viewer.gigabytesUnit];
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const exact = new Intl.NumberFormat();

function sizeLabel(bytes) {
  let unit = 0;
  while (bytes >= 1000 && unit < units.length - 1) {
    bytes /= 1000;
    unit++;
  }
  return formatCopy(STRINGS.viewer.archive.download.size, { amount: number.format(bytes), unit: units[unit] });
}

const downloadRows = [["download-pdf", "size-pdf"], ["download", "size-wacz"], ["download-plain", "size-plain"]];
const downloadURLs = new Set();
let downloadState;

function sizeFor(id, size) {
  const label = $(id);
  label.textContent = size == null ? "" : sizeLabel(size);
  label.title = size == null ? "" : formatCopy(STRINGS.viewer.archive.download.sizeTooltip, { size: exact.format(size) });
}

function setDownload(index, url, name, size) {
  const [row, label] = downloadRows[index];
  $(row).href = url;
  $(row).download = name;
  $(row).removeAttribute("aria-disabled");
  sizeFor(label, size);
}

function resetDownloads() {
  downloadState = null;
  for (const url of downloadURLs) URL.revokeObjectURL(url);
  downloadURLs.clear();
  for (const [row, label] of downloadRows) {
    $(row).removeAttribute("href");
    $(row).removeAttribute("download");
    $(row).setAttribute("aria-disabled", "true");
    sizeFor(label, null);
  }
  $("download-status").hidden = true;
  $("download-status").textContent = "";
}

async function preparePDFs() {
  const state = downloadState;
  if (!state || state.pending || state.ready) return;
  state.pending = true;
  const message = $("download-status");
  message.hidden = false;
  message.textContent = STRINGS.viewer.preparingPDFs;
  const track = (blob) => {
    const url = URL.createObjectURL(blob);
    downloadURLs.add(url);
    return url;
  };
  try {
    const pdf = await state.originalPDF();
    if (downloadState !== state) return;
    if (!$("download-pdf").hasAttribute("href"))
      setDownload(0, track(pdf), `rwp-na-${state.id}.pdf`, pdf.size);
    const { stripArchive } = await import("./plain-pdf.mjs");
    const bytes = await stripArchive(await pdf.arrayBuffer(), new Uint8Array(await state.archive.arrayBuffer()));
    if (downloadState !== state) return;
    const plain = new Blob([bytes], { type: "application/pdf" });
    setDownload(2, track(plain), `rwp-na-${state.id}-plain.pdf`, plain.size);
    state.ready = true;
    message.hidden = true;
  } catch {
    if (downloadState !== state) return;
    message.textContent = $("download-pdf").hasAttribute("href")
      ? STRINGS.viewer.plainPDFUnavailableCloseAndReopenDownload
      : STRINGS.viewer.pDFDownloadsUnavailableCloseAndReopenDownload;
  } finally { state.pending = false; }
}

const disclosures = [
  [$("archive-menu-button"), $("archive-menu-panel")],
  [$("download-button"), $("download-panel")],
  [$("open-button"), $("quick-open")],
];
let currentDisclosure;
function closeDisclosure(restore = false) {
  if (!currentDisclosure) return;
  const [button, panel] = currentDisclosure;
  currentDisclosure = null;
  button.setAttribute("aria-expanded", "false");
  panel.hidden = true;
  if (restore) button.focus();
}
for (const pair of disclosures) {
  const [button, panel] = pair;
  button.addEventListener("click", () => {
    if (currentDisclosure === pair) return closeDisclosure();
    closeDisclosure();
    currentDisclosure = pair;
    button.setAttribute("aria-expanded", "true");
    panel.hidden = false;
    if (button === $("open-button")) $("block").focus();
    if (button === $("download-button")) void preparePDFs();
  });
}
document.addEventListener("click", (event) => {
  if (currentDisclosure && !currentDisclosure.some((element) => element.contains(event.target))) closeDisclosure();
});
document.addEventListener("focusin", (event) => {
  if (currentDisclosure && !currentDisclosure.some((element) => element.contains(event.target))) closeDisclosure();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && currentDisclosure && !tokenDialog.open) {
    event.preventDefault();
    closeDisclosure(true);
  }
});
$("archive-menu-panel").addEventListener("click", (event) => {
  if (event.target.closest("a, button")) closeDisclosure(true);
});

function identify(input) {
  const candidate = input.trim();
  if (isID(candidate)) return candidate;
  try {
    const url = new URL(
      candidate.includes("://") ? candidate : `https://${candidate}`,
    );
    const block = /^\/block\/([1-9]\d{0,14})\/?$/.exec(url.pathname);
    return ["www.are.na", "are.na"].includes(url.hostname) ? block?.[1] : null;
  } catch {
    return null;
  }
}

function status(message, error = false) {
  $("state").textContent = message;
  $("state").toggleAttribute("data-error", error);
}

const loadPhases = {
  block: STRINGS.viewer.checkingTheAreNaBlock,
  connect: STRINGS.viewer.connectingToArchiveStorage,
  retry: STRINGS.viewer.tryingAreNaArchiveStorage,
  download: STRINGS.viewer.archive.download.ingArchive,
  replay: STRINGS.viewer.startingReplay,
};

function loadProgress(update) {
  const panel = $("archive-loading");
  const phase = $("archive-load-phase");
  const bytes = $("archive-load-bytes");
  const bar = $("archive-load-progress");
  panel.hidden = !update;
  const message = loadPhases[update?.phase] ?? "";
  if (phase.textContent !== message) phase.textContent = message;
  if (update?.total) {
    const { received, total } = update;
    const count = formatCopy(STRINGS.viewer.archive.download.progressBytes, { received: exact.format(received), total: exact.format(total) });
    bar.max = total;
    bar.value = received;
    bar.setAttribute("aria-valuetext", formatCopy(STRINGS.viewer.archive.download.progressAccessible, { received: exact.format(received), total: exact.format(total) }));
    bytes.textContent = count;
  } else {
    bar.removeAttribute("value");
    bar.removeAttribute("aria-valuetext");
    bytes.textContent = "";
  }
}

function setReplayMode(title, id) {
  const loaded = title !== undefined;
  document.body.classList.toggle("loaded", loaded);
  closeDisclosure();
  $("archive-info").hidden = $("archive-actions").hidden = !loaded;
  $("landing-brand").hidden = $("landing-nav").hidden = loaded;
  const nav = $(loaded ? "archive-menu-panel" : "landing-nav");
  if ($("viewer-nav").parentElement !== nav) nav.append($("viewer-nav"), $("token-button"));
  $("intro").hidden = loaded;
  const archiveTitle = $("archive-title");
  archiveTitle.textContent = archiveTitle.title = title ?? "";
  const arenaLink = $("archive-arena");
  const arenaPage = loaded ? blockPageURL(id) : null;
  arenaLink.hidden = !arenaPage;
  if (arenaPage) arenaLink.href = arenaPage;
  else arenaLink.removeAttribute("href");
  const form = $("open");
  const destination = $(loaded ? "quick-open" : "landing-open");
  form.querySelector("button[type=submit]").textContent = loaded ? STRINGS.viewer.archive.quickOpenButton : STRINGS.viewer.archive.openButton;
  $("block").placeholder = loaded ? STRINGS.viewer.archive.quickOpenPlaceholder : STRINGS.viewer.archive.openForm.inputPlaceholder;
  if (form.parentElement !== destination) {
    const focused = document.activeElement;
    destination.append(form);
    if (form.contains(focused)) focused.focus({ preventScroll: true });
  }
}

async function load() {
  active?.abort();
  const profile = checkProfile();
  clearBrowseResults();
  resetDownloads();
  $("replay").replaceChildren();
  $("replay-note").hidden = true;
  if (objectURL) URL.revokeObjectURL(objectURL);
  objectURL = null;
  setReplayMode();
  const hash = location.hash.slice(1);
  const state = browseState(hash);
  $("browse").hidden = !state;
  $("landing-open").hidden = Boolean(state);
  $("intro").hidden = Boolean(state);
  for (const view of ["search", "channel", "my-channels"]) {
    const link = $(`${view}-link`);
    if (state?.view === view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const request = new AbortController();
  active = request;
  status("");
  loadProgress();
  if (state) return browse(state, { token, profile, signal: request.signal, onUnauthorized: rejectToken });
  if (!hash) return;
  if (!isID(hash))
    return status(STRINGS.viewer.archive.enterAnAreNaBlockURLOrNumeric, true);
  $("block").value = hash;
  let loadPhase;
  try {
    const { title, source, archive, pdfSize, originalPDF } = await openArchive(hash, {
      signal: request.signal,
      proxy,
      token,
      onUnauthorized: rejectToken,
      onProgress: (update) => {
        if (request.signal.aborted) return;
        loadPhase = update.phase;
        loadProgress(update);
      },
    });
    request.signal.throwIfAborted();
    loadProgress({ phase: "replay" });
    objectURL = URL.createObjectURL(archive);
    downloadState = { id: hash, originalPDF, archive };
    setDownload(1, objectURL, `rwp-na-${hash}.wacz`, archive.size);
    sizeFor("size-pdf", pdfSize);
    setReplayMode(title, hash);
    status(title);
    if (host) {
      await mountCrossOrigin($("replay"), host, { archive, source, signal: request.signal });
    } else {
      const note = $("replay-note");
      note.textContent = STRINGS.viewer.archive.safePreviewArchivedStylesImagesAndScripts;
      note.hidden = false;
      await mountReplay($("replay"), objectURL, source, "./isolated-replay/", request.signal);
    }
  } catch (error) {
    if (!request.signal.aborted) {
      const message = error.name === "TimeoutError"
        ? loadPhase === "block"
          ? STRINGS.viewer.archive.areNaTookTooLongToRespondTry
          : STRINGS.viewer.archive.theArchiveDownloadTimedOutCheckYour
        : error.message;
      status(message, true);
    }
  } finally {
    if (!request.signal.aborted) loadProgress();
  }
}

$("open").addEventListener("submit", (event) => {
  event.preventDefault();
  const value = $("block").value;
  const id = identify(value);
  const channel = !id && /^(?:https?:\/\/)?(?:www\.)?are\.na\//i.test(value.trim()) && identifyChannel(value);
  const target = id ? `#${id}` : channel ? `#channel?${new URLSearchParams({ ref: channel })}` : null;
  if (!target) return status(STRINGS.viewer.archive.enterAnAreNaBlockURLOrNumeric, true);
  if (location.hash === target) void load();
  else location.hash = target;
});
window.addEventListener("hashchange", load);
window.addEventListener("upweb:refresh", load);
const authReady = (async () => {
  await initRemember();
  if (callback?.error) showSignIn(callback.error);
  else if (callback) {
    try {
      const before = canShareSaved() ? storedSession()?.id : undefined;
      const next = await exchangeCode(redirect, callback);
      // A v1 remembered sign-in can be migrated during this page load; use the
      // revision captured on OAuth launch and check again after the network call.
      await updateSession(() => {
        if (before !== callback.revision || (canShareSaved() && storedSession()?.id !== before))
          throw new Error(STRINGS.viewer.signIn.changedInAnotherTabStart);
        applyToken(next, callback.remember);
      });
    } catch (error) {
      showSignIn(error instanceof TypeError ? STRINGS.viewer.couldNotReachAreNaToFinishSign : error.message);
    }
  } else if (location.hash === "#sign-in") {
    history.replaceState(null, "", location.pathname);
    if (!token) showSignIn();
  }
})();
// Existing extension versions can still use the tab-only session API. No
// external messaging listener, DOM value, or request is used to pass a bearer.
if (canSignIn) {
  Object.defineProperty(window, "upwebAreNaSession", {
    value: async (rejected = "") => {
      await authReady;
      reconcileAccount();
      if (!rejected) return remembered && !canShareSaved() ? "" : token;
      const current = token;
      if (current && await credentialID(current) === rejected) await rejectToken(current);
      return "";
    },
  });
  Object.defineProperty(window, "upwebRememberedSignIn", {
    value: async (restore) => {
      await authReady;
      if (location.pathname !== "/" || !canShareSaved()) return;
      if (!restore) return storedSession();
      return updateSession(() => {
        if (!canShareSaved()) return;
        const current = storedSession();
        // A clear marker, active tab-only account, or newer site copy always
        // stops a restore. Recheck inside the viewer, not against an old read.
        if (current || token) return current;
        const next = readSession(restore);
        if (next?.kind !== "saved") return null;
        writeSession(next);
        reconcileAccount();
        accounts?.postMessage("refresh");
        return next;
      });
    },
  });
}
void authReady.then(() => {
  void load();
  if (canShareSaved()) notifyExtension();
});
