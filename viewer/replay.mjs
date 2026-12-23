import { STRINGS } from "../copy/runtime.mjs";
export function mountReplay(container, objectURL, source, replayBase) {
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
