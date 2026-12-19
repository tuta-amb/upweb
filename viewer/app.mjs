import { openArchive } from "./archive.mjs";
import { browse, browseState } from "./browse.mjs";
import { bridgeURL, mountCrossOrigin, mountReplay } from "./replay.mjs";

const $ = (id) => document.getElementById(id);
const isID = (value) => /^[1-9]\d{0,14}$/.test(value);
const proxy = document
  .querySelector('meta[name="upweb-s3-proxy"]')
  ?.content.trim();
const replayHost = document.querySelector('meta[name="upweb-replay-host"]')?.content.trim();
let active, objectURL, token = "";
const tokenDialog = $("token-dialog");
const tokenInput = $("token-input");

function applyToken(value) {
  token = value;
  $("token-button").textContent = token ? "Update Are.na token" : "Set Are.na token";
  $("token-clear").hidden = !token;
  void load();
}

$("token-button").addEventListener("click", () => {
  tokenInput.value = "";
  tokenDialog.showModal();
  tokenInput.focus();
});
$("token-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const value = tokenInput.value.trim();
  if (!/^[!-~]{1,2048}$/.test(value)) {
    tokenInput.setCustomValidity("Enter an Are.na token with no spaces.");
    tokenInput.reportValidity();
    return;
  }
  tokenDialog.close();
  applyToken(value);
});
tokenInput.addEventListener("input", () => tokenInput.setCustomValidity(""));
tokenDialog.addEventListener("close", () => {
  tokenInput.value = "";
  tokenInput.setCustomValidity("");
});
$("token-cancel").addEventListener("click", () => tokenDialog.close());
$("token-clear").addEventListener("click", () => {
  tokenDialog.close();
  applyToken("");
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
  for (const view of ["search", "channel"]) {
    const link = $(`${view}-link`);
    if (state?.view === view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const request = new AbortController();
  active = request;
  status("");
  if (state) return browse(state, { token, signal: request.signal });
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
    });
    request.signal.throwIfAborted();
    objectURL = URL.createObjectURL(archive);
    showSizes(archive.size, pdfSize);
    download.href = objectURL;
    download.download = `upweb-${hash}.wacz`;
    download.hidden = false;
    setReplayMode(title);
    status(title);
    const host = replayHost && bridgeURL(replayHost);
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
void load();
