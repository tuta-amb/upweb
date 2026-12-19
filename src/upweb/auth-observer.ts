import { REPLAY } from "./arena.mjs";
import { SESSION_CHANGED, SESSION_SYNCED } from "../../viewer/remembered.mjs";

// No bearer crosses the isolated world bridge. Only the worker can inspect or
// update the saved session, through the gated API on this exact document.
if (
  window.top === window &&
  isSecureContext &&
  location.origin === new URL(REPLAY).origin
) {
  // /oauth is rewritten in place to / after its one-time callback is consumed.
  window.addEventListener(SESSION_CHANGED, (event) => {
    if (location.pathname !== "/") return;
    const id = (event as CustomEvent).detail;
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) return;
    void chrome.runtime
      .sendMessage({ upwebRememberedChanged: true })
      .then((result?: { synced?: boolean }) => {
        if (result?.synced)
          window.dispatchEvent(new CustomEvent(SESSION_SYNCED, { detail: id }));
      })
      .catch(() => {});
  });
}
