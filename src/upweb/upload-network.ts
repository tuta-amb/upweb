import { isStorageUploadURL } from "./arena.mjs";

const ARM = "upweb:arm-native-capture-upload";
const ACK = "upweb:native-capture-upload-armed";
const ARM_TIMEOUT_MS = 2_000;
const ARM_LIFETIME_MS = 15_000;

export async function armNativeCaptureUpload() {
  const controller = navigator.serviceWorker.controller;
  if (!controller) return; // The capture already sends directly.
  const { port1, port2 } = new MessageChannel();
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      port1.close();
      port2.close();
      resolve();
    };
    // An old worker can still upload through its normal network path. Do not
    // make sending depend on the acknowledgment during an extension update.
    const timer = setTimeout(done, ARM_TIMEOUT_MS);
    port1.onmessage = ({ data }) => {
      if (data === ACK) done();
    };
    try {
      controller.postMessage(ARM, [port2]);
    } catch {
      done();
    }
  });
}

export function letCaptureUploadsUseNativeXHR(scope: ServiceWorkerGlobalScope) {
  const armed = new Map<string, { until: number; types: Set<string> }>();
  const prune = () => {
    const now = performance.now();
    for (const [id, { until }] of armed) if (until <= now) armed.delete(id);
  };
  scope.addEventListener("message", (event) => {
    const { data, source, ports } = event;
    if (data !== ARM || !ports[0] || !source || !("id" in source)) return;
    if (!source.id || source.type !== "window") return;
    const url = new URL(source.url);
    if (
      url.protocol !== scope.location.protocol ||
      url.host !== scope.location.host ||
      url.pathname !== "/upweb-control.html"
    ) return;

    prune();
    armed.set(source.id, {
      until: performance.now() + ARM_LIFETIME_MS,
      types: new Set(["application/pdf", "image/png"]),
    });
    ports[0].postMessage(ACK);
    ports[0].close();
  });

  // Registered before WABAC's fetch listener. If neither listener calls
  // respondWith, Chrome sends the original XHR and emits native upload events.
  scope.addEventListener("fetch", (event) => {
    if (event.request.method !== "PUT" || !armed.has(event.clientId)) return;
    prune();
    const permit = armed.get(event.clientId);
    if (!permit) return;
    const { credentials, headers, mode, url } = event.request;
    if (
      credentials === "include" ||
      headers.has("authorization") ||
      mode !== "cors" ||
      !isStorageUploadURL(new URL(url))
    ) return;
    if (!permit.types.delete(headers.get("content-type") ?? "")) return;
    if (!permit.types.size) armed.delete(event.clientId);
    event.stopImmediatePropagation();
  });
}
