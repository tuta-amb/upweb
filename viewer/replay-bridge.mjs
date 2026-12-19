import { mountReplay } from "./replay.mjs";

const configured = new URL(location.href).searchParams.get("parent");
const parentURL = URL.parse(configured);
const parentOrigin = parentURL?.origin;
if (window.parent !== window && parentOrigin && parentOrigin !== "null" && parentOrigin !== location.origin) {
  const receive = (event) => {
    if (event.source !== window.parent || event.origin !== parentOrigin || event.data?.type !== "upweb:replay-archive") return;
    const { archive, source } = event.data;
    if (!(archive instanceof Blob)) return;
    window.removeEventListener("message", receive);
    const url = URL.createObjectURL(archive);
    window.addEventListener("pagehide", () => URL.revokeObjectURL(url), { once: true });
    mountReplay(document.body, url, source, "./player/");
  };
  window.addEventListener("message", receive);
  window.parent.postMessage({ type: "upweb:replay-ready" }, parentOrigin);
}
