import { beginOAuth, consumeCallback, exchangeCode, SAVED_KEY, validToken } from "./auth.mjs";
import { SITE_SESSION, SESSION_CHANGED, SESSION_SYNCED, readSession } from "./remembered.mjs";
import { credentialID } from "../src/upweb/credential.mjs";
import { openArchive } from "./archive.mjs";
import { blockPageURL, currentProfile } from "./arena.mjs";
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
  const label = profile ? `@${profile.username}` : token ? "Are.na account" : "Sign in to Are.na";
  $("token-label").textContent = label;
  if (profile) button.setAttribute("aria-label", `Are.na account: ${label}`);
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
    ? `Signed in as @${profile.username} · User ID ${profile.id}`
    : accountCheck?.failed ? "Could not verify your Are.na profile." : "Checking your Are.na profile…";
  $("token-retry").hidden = !token || !accountCheck?.failed;
  $("token-button").disabled = !canSignIn;
  $("token-clear").hidden = !token && !remembered;
  $("remember-option").hidden = !canRemember;
  const storageStatus = $("remember-status");
  storageStatus.textContent = rememberIssue || (rememberWriteFailed
    ? "This browser could not save the sign-in. It will end when you reload or close the tab."
    : token ? remembered ? "Remembered on this browser." : "Tab only. To stay signed in, check Remember sign-in and sign in again." : "");
  storageStatus.hidden = !storageStatus.textContent;
  $("token-help").textContent = "Are.na will ask for permission to open private archives and upload from the upweb extension. " + (canRemember
    ? "Remember sign-in keeps a local copy on this site and in upweb if it is installed. Otherwise, sign-in ends when you reload or close this tab."
    : "Sign-in ends when you reload or close this tab.");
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
    rememberIssue = "Remembering sign-in requires the separate replay site.";
    return;
  }
  if (!navigator.serviceWorker) {
    rememberIssue = "This browser does not allow the service worker check needed to remember sign-in.";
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
    rememberIssue = "This browser blocked access to the storage needed to remember sign-in.";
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
      if (!value || !save) throw new Error("Could not delete the remembered sign-in. Clear this site's browser data to sign out.");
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
    let message = "Are.na rejected this sign-in. Sign in again to continue.";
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
    tokenError("Could not start Are.na sign-in. Check your browser's site storage permissions.");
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

const units = ["B", "kB", "MB", "GB"];
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const exact = new Intl.NumberFormat();

function sizeLabel(bytes) {
  let unit = 0;
  while (bytes >= 1000 && unit < units.length - 1) {
    bytes /= 1000;
    unit++;
  }
  return `${number.format(bytes)} ${units[unit]}`;
}

function showSizes(wacz, pdf) {
  const label = $("archive-sizes");
  label.textContent = `WACZ ${sizeLabel(wacz)} · PDF ${
    pdf === null ? "unknown" : sizeLabel(pdf)
  }`;
  label.title = `WACZ ${exact.format(wacz)} bytes · PDF ${
    pdf === null ? "size unknown" : `${exact.format(pdf)} bytes`
  }`;
}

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

function setReplayMode(title, id) {
  const loaded = title !== undefined;
  document.body.classList.toggle("loaded", loaded);
  $("archive-actions").hidden = !loaded;
  $("intro").hidden = loaded;
  const archiveTitle = $("archive-title");
  archiveTitle.hidden = !loaded;
  archiveTitle.textContent = archiveTitle.title = title ?? "";
  const arenaLink = $("archive-arena");
  const arenaPage = loaded ? blockPageURL(id) : null;
  arenaLink.hidden = !arenaPage;
  if (arenaPage) arenaLink.href = arenaPage;
  else arenaLink.removeAttribute("href");
  const form = $("open");
  const destination = $(loaded ? "quick-open" : "landing-open");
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
  const download = $("download");
  download.hidden = true;
  download.removeAttribute("href");
  download.removeAttribute("download");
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
  if (state) return browse(state, { token, profile, signal: request.signal, onUnauthorized: rejectToken });
  if (!hash) return;
  if (!isID(hash))
    return status("Enter an Are.na block URL or numeric ID.", true);
  $("block").value = hash;
  status("Checking the block and archive…");
  try {
    const { title, source, archive, pdfSize } = await openArchive(hash, {
      signal: request.signal,
      proxy,
      token,
      onUnauthorized: rejectToken,
    });
    request.signal.throwIfAborted();
    objectURL = URL.createObjectURL(archive);
    showSizes(archive.size, pdfSize);
    download.href = objectURL;
    download.download = `upweb-${hash}.wacz`;
    download.hidden = false;
    setReplayMode(title, hash);
    status(title);
    if (host) {
      await mountCrossOrigin($("replay"), host, { archive, source, signal: request.signal });
    } else {
      const note = $("replay-note");
      note.textContent = "Safe preview: archived styles, images, and scripts may not load. Download the WACZ for full replay.";
      note.hidden = false;
      mountReplay($("replay"), objectURL, source, "./isolated-replay/");
    }
  } catch (error) {
    if (!request.signal.aborted) status(error.message, true);
  }
}

$("open").addEventListener("submit", (event) => {
  event.preventDefault();
  const id = identify($("block").value);
  if (!id) return status("Enter an Are.na block URL or numeric ID.", true);
  if (location.hash === `#${id}`) void load();
  else location.hash = id;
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
          throw new Error("Sign-in changed in another tab. Start again to switch accounts.");
        applyToken(next, callback.remember);
      });
    } catch (error) {
      showSignIn(error instanceof TypeError ? "Could not reach Are.na to finish sign-in. Try again." : error.message);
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
