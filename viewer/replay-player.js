// ReplayWeb.page normally gets its player document from the /player/ service
// worker. A hard reload in Gecko can send that nested navigation to the network
// instead, even with an active worker. From this static fallback, make one
// ordinary navigation to the same URL so the worker can serve the player.
const url = new URL(location.href);
const retry = "upweb-replay-retry";
if (window.parent !== window.top && !url.searchParams.has(retry)) {
  const sameOriginParent = (() => {
    try {
      return window.parent.location.origin === url.origin;
    } catch {
      return false;
    }
  })();
  if (sameOriginParent) {
    // Change the query, not the hash: replay state lives in the hash and a
    // fragment-only change would not make a new document request.
    url.searchParams.set(retry, "1");
    window.addEventListener("load", () => setTimeout(() => location.replace(url), 0), { once: true });
  }
}
