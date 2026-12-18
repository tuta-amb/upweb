import { openArchive } from "./archive.mjs";

const $ = (id) => document.getElementById(id);
const isID = (value) => /^[1-9]\d{0,14}$/.test(value);
const proxy = document
  .querySelector('meta[name="upweb-s3-proxy"]')
  ?.content.trim();
let active, objectURL;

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

async function load() {
  active?.abort();
  $("replay").replaceChildren();
  if (objectURL) URL.revokeObjectURL(objectURL);
  objectURL = null;
  $("intro").hidden = false;
  const hash = location.hash.slice(1);
  if (!hash) return status("");
  if (!isID(hash))
    return status("Enter an Are.na block URL or numeric ID.", true);
  $("block").value = hash;
  const request = new AbortController();
  active = request;
  status("Checking the block and archive…");
  try {
    const { title, source, archive } = await openArchive(hash, {
      signal: request.signal,
      proxy,
    });
    request.signal.throwIfAborted();
    objectURL = URL.createObjectURL(archive);
    const player = document.createElement("replay-web-page");
    player.setAttribute("source", `${objectURL}#archive.wacz`);
    if (source) player.setAttribute("url", source);
    player.setAttribute("sandbox", "");
    player.setAttribute("replayBase", "./replay/");
    player.setAttribute("noCache", "");
    player.setAttribute("hideMetadataSidebar", "");
    $("replay").append(player);
    $("intro").hidden = true;
    status(title);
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
void load();
