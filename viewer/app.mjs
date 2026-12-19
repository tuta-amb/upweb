import { beginOAuth, consumeCallback, exchangeCode, SAVED_KEY, validToken } from "./auth.mjs";
import { credentialID } from "../src/upweb/credential.mjs";
import { openArchive } from "./archive.mjs";
import { currentProfile } from "./arena.mjs";
import { browse, browseState, clearBrowseResults } from "./browse.mjs";
import { bridgeURL, mountCrossOrigin, mountReplay } from "./replay.mjs";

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
let rememberIssue = "", rememberWriteFailed = false;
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
    ? "Without asking this browser to remember you, sign-in ends when you reload or close this tab."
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

function persisted() {
  try {
    const saved = canRemember ? localStorage.getItem(SAVED_KEY) : null;
    return validToken(saved) ? saved : "";
  } catch { return ""; }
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
    const scopes = await navigator.serviceWorker.getRegistrations();
    const oldReplay = new URL("./replay/", location.href).href;
    if (scopes.some(({ scope }) => scope === oldReplay) || navigator.serviceWorker.controller) {
      rememberIssue = "An old service worker is blocking remembered sign-in. Close other viewer tabs, unregister the viewer site's old worker in browser settings, then reload.";
      return;
    }
    const stored = localStorage.getItem(SAVED_KEY);
    canRemember = true;
    token = validToken(stored) ? stored : "";
    remembered = Boolean(token);
  } catch {
    rememberIssue = "This browser blocked access to the storage needed to remember sign-in.";
  }
}

function applyToken(value, save = false) {
  rememberWriteFailed = false;
  if (canRemember) {
    try {
      if (save) localStorage.setItem(SAVED_KEY, value);
      else localStorage.removeItem(SAVED_KEY);
    } catch {
      if (!value) throw new Error("Could not delete the remembered sign-in. Clear this site's browser data to sign out.");
      rememberWriteFailed = save;
      save = false;
    }
  }
  token = value;
  remembered = canRemember && save;
  accounts?.postMessage("refresh");
}

function rejectToken(rejected) {
  if (token !== rejected || !token) return;
  let message = "Are.na rejected this sign-in. Sign in again to continue.";
  try { applyToken(""); } catch (error) { message = error.message; }
  token = "";
  remembered = false;
  void load();
  showSignIn(message);
}

function reconcileAccount() {
  const next = persisted();
  if (next === token) return;
  token = next;
  remembered = Boolean(token);
  void load();
}
accounts?.addEventListener("message", ({ data }) => {
  if (data === "refresh") reconcileAccount();
});
window.addEventListener("storage", ({ key }) => {
  if (key === SAVED_KEY || key === null) reconcileAccount();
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
    await beginOAuth(redirect, canRemember && remember.checked, location.hash);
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
$("token-clear").addEventListener("click", () => {
  try {
    applyToken("");
    tokenDialog.close();
    void load();
  } catch (error) { tokenError(error.message); }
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

function setReplayMode(title) {
  const loaded = title !== undefined;
  document.body.classList.toggle("loaded", loaded);
  $("archive-actions").hidden = !loaded;
  $("intro").hidden = loaded;
  const archiveTitle = $("archive-title");
  archiveTitle.hidden = !loaded;
  archiveTitle.textContent = archiveTitle.title = title ?? "";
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
    setReplayMode(title);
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
      applyToken(await exchangeCode(redirect, callback), callback.remember);
    } catch (error) {
      showSignIn(error instanceof TypeError ? "Could not reach Are.na to finish sign-in. Try again." : error.message);
    }
  } else if (location.hash === "#sign-in") {
    history.replaceState(null, "", location.pathname);
    if (!token) showSignIn();
  }
})();
// The extension executes its own getter call on the exact viewer root only.
// No external messaging listener, DOM value, or request is used to pass the token.
if (canSignIn) Object.defineProperty(window, "upwebAreNaSession", {
  value: async (rejected = "") => {
    await authReady;
    if (!rejected) return token;
    const current = token;
    if (current && await credentialID(current) === rejected) rejectToken(current);
    return "";
  },
});
void authReady.then(load);
