import { REPLAY } from "./arena.mjs";
import { viewerPage, withViewer } from "./backup-worker";

type Result = { token?: string; error?: string };
const origin = new URL(REPLAY).origin;

async function callSession(tabId: number, rejected = "") {
  try {
    const [reply] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: (expectedOrigin: string, rejectedID: string) => {
        if (
          location.origin !== expectedOrigin ||
          location.pathname !== "/" ||
          !isSecureContext ||
          window.top !== window
        )
          return "";
        const viewer = window as Window & {
          upwebAreNaSession?: (rejected: string) => Promise<string>;
        };
        if (typeof viewer.upwebAreNaSession !== "function") return "";
        return Promise.race([
          viewer.upwebAreNaSession(rejectedID),
          new Promise<string>((resolve) => setTimeout(() => resolve(""), 2000)),
        ]);
      },
      args: [origin, rejected],
    });
    const token = reply?.result;
    return typeof token === "string" &&
      /^[A-Za-z\d._~+/-]{1,2046}={0,2}$/.test(token)
      ? token
      : "";
  } catch {
    return ""; // The tab may have navigated or closed. Never use a stale copy.
  }
}

async function viewerTabs() {
  const tabs: { id?: number; url?: string; incognito?: boolean }[] =
    await chrome.tabs.query({
      url: `${origin}/*`,
      status: "complete",
    });
  return tabs
    .filter(
      (tab) =>
        !tab.incognito && viewerPage(tab.url) && typeof tab.id === "number",
    )
    .map((tab) => tab.id!);
}

async function rejectSession(credential: string): Promise<Result> {
  const tabs = await viewerTabs();
  if (tabs.length)
    await Promise.all(tabs.map((id) => callSession(id, credential)));
  else
    await withViewer((id) => callSession(id, credential), true).catch(
      () => null,
    );
  return {};
}

async function currentSession(useRemembered: boolean): Promise<Result> {
  const viewers = await viewerTabs();
  const values = await Promise.all(viewers.map((id) => callSession(id)));
  const tokens = [...new Set(values.filter(Boolean))];
  if (tokens.length > 1)
    return {
      error:
        "More than one Are.na account is signed in. Sign out in the extra viewer tabs before uploading.",
    };
  if (tokens.length) return { token: tokens[0] };
  if (viewers.length || !useRemembered) return {};
  // Open the viewer briefly if needed to read a remembered sign-in. This goes
  // through the viewer's own deployment/worker checks, never raw site storage.
  return {
    token:
      (await withViewer((id) => callSession(id), true).catch(() => null)) ||
      undefined,
  };
}

export function setupAreNaSignIn() {
  chrome.runtime.onInstalled.addListener(() => {
    void chrome.storage.local.remove("upwebToken").catch(() => {});
  });
  chrome.runtime.onMessage.addListener(
    (
      message: { upwebAuth?: string; credential?: string },
      sender: { url?: string; tab?: { incognito?: boolean } },
      reply: (out: Result) => void,
    ) => {
      if (
        !message?.upwebAuth ||
        !sender.url?.startsWith(chrome.runtime.getURL("upweb-control.html?"))
      )
        return;
      if (sender.tab?.incognito) {
        reply({
          error:
            "Are.na sign-in is available only in a regular browser window.",
        });
        return;
      }
      const action = message.upwebAuth;
      let operation: Promise<Result>;
      if (action === "sign-in") {
        operation = chrome.tabs
          .create({ url: `${REPLAY}#sign-in` })
          .then(() => ({}));
      } else if (action === "read" || action === "read-saved") {
        operation = currentSession(action === "read-saved");
      } else if (
        action === "rejected" &&
        message.credential &&
        /^[a-f0-9]{64}$/.test(message.credential)
      ) {
        operation = rejectSession(message.credential);
      } else return;
      void operation.then(reply, () =>
        reply({
          error: "Could not reach the Are.na viewer sign-in. Try again.",
        }),
      );
      return true;
    },
  );
}
