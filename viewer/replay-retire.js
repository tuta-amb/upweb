// Served at the former replay worker's URL too, so stale viewer tabs cannot
// reinstall an archive-serving worker. This worker never handles fetches.
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("message", (event) => {
  const port = event.ports[0];
  if (event.data !== "upweb:legacy-replay-idle" || !port) return;
  event.waitUntil((async () => {
    // Unregister alone leaves existing clients alive. Keep the credential gate
    // closed until neither this worker nor the old replay URLs have clients.
    const scoped = await self.clients.matchAll({ type: "all", includeUncontrolled: true });
    const controlled = await self.clients.matchAll({ type: "all" });
    const scope = self.registration.scope;
    // Firefox also lists the retirement service worker itself as a client.
    const isThisWorker = ({ type, url }) => type === "serviceworker" && url === self.location.href;
    port.postMessage(!controlled.some((client) => !isThisWorker(client)) &&
      !scoped.some((client) => !isThisWorker(client) && client.url.startsWith(scope)));
  })());
});
