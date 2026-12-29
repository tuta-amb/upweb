import { STRINGS } from "../copy/runtime.mjs";
// ReplayWeb.page loads its frame once the worker is registered, which can be
// before the worker is able to serve it. Wait for activation so the frame's
// first request does not fall through to the network on a slow first visit.
async function replayWorkerActive(replayBase) {
  try {
    const script = new URL("sw.js?serveIndex=1", new URL(replayBase, location.href));
    const registration = await navigator.serviceWorker.register(script, { scope: replayBase });
    const worker = registration.active ?? registration.waiting ?? registration.installing;
    if (!worker || worker.state === "activated") return;
    await new Promise((resolve) => {
      setTimeout(resolve, 15_000);
      worker.addEventListener("statechange", () => {
        if (worker.state === "activated" || worker.state === "redundant") resolve();
      });
    });
  } catch {
    // ReplayWeb.page reports registration failures itself.
  }
}

export async function mountReplay(container, objectURL, source, replayBase, signal) {
  await replayWorkerActive(replayBase);
  if (signal?.aborted) return;
  const player = document.createElement("replay-web-page");
  player.setAttribute("source", `${objectURL}#archive.wacz`);
  if (source) player.setAttribute("url", source);
  player.setAttribute("sandbox", "");
  player.setAttribute("replayBase", replayBase);
  player.setAttribute("noCache", "");
  player.setAttribute("hideMetadataSidebar", "");
  container.append(player);
}

export function bridgeURL(value) {
  const url = URL.parse(value, location.href);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url?.hostname);
  if (!url || url.origin === location.origin || url.username || url.password ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))) return null;
  url.search = "";
  url.hash = "";
  url.searchParams.set("parent", location.origin);
  return url;
}

export function mountCrossOrigin(container, bridge, { archive, source, signal }) {
  const frame = document.createElement("iframe");
  frame.title = STRINGS.viewer.replay.replayWebArchive;
  frame.referrerPolicy = "no-referrer";
  frame.setAttribute("allow", "fullscreen");
  frame.src = bridge.href;
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-downloads allow-popups allow-popups-to-escape-sandbox");
  frame.className = "replay-host";
  return new Promise((resolve, reject) => {
    const ready = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    const listener = (event) => {
      if (event.source !== frame.contentWindow || event.origin !== bridge.origin || event.data?.type !== "upweb:replay-ready") return;
      window.removeEventListener("message", listener);
      frame.contentWindow.postMessage({ type: "upweb:replay-archive", archive, source }, bridge.origin);
      resolve();
    };
    window.addEventListener("message", listener, { signal: ready });
    ready.addEventListener("abort", () => {
      reject(new Error(STRINGS.viewer.replay.theSeparateReplayHostDidNotRespond));
    }, { once: true });
    container.append(frame);
  });
}
