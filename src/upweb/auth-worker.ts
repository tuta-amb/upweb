import { STRINGS } from "../../copy/runtime.mjs";
import { REPLAY } from "./arena.mjs";
import { viewerPage, withViewer } from "./backup-worker";
import { credentialID } from "./credential.mjs";
import {
  EXT_SESSION,
  INVALID_SESSIONS,
  readSession,
  type Remembered,
} from "../../viewer/remembered.mjs";

type Result = { token?: string; error?: string; synced?: boolean };
type Target = { tabId: number; documentIds?: string[] };
type Mode = "session" | "reject" | "remembered" | "restore";
const origin = new URL(REPLAY).origin;

async function onViewer(
  target: Target,
  mode: Mode,
  value?: string | Remembered,
) {
  try {
    const [reply] = await chrome.scripting.executeScript({
      target,
      world: "MAIN",
      func: (
        expectedOrigin: string,
        action: Mode,
        data?: string | Remembered,
      ) => {
        if (
          location.origin !== expectedOrigin ||
          location.pathname !== "/" ||
          !isSecureContext ||
          window.top !== window
        )
          return;
        const viewer = window as Window & {
          upwebAreNaSession?: (rejected?: string) => Promise<string>;
          upwebRememberedSignIn?: (restore?: Remembered) => Promise<unknown>;
        };
        // Old viewer documents may still hold the pre-sync in-memory token
        // after sign-out elsewhere. Require the versioned bridge even for reads.
        if (typeof viewer.upwebRememberedSignIn !== "function") return;
        const call =
          action === "session" || action === "reject"
            ? viewer.upwebAreNaSession?.(typeof data === "string" ? data : "")
            : viewer.upwebRememberedSignIn?.(
                typeof data === "object" ? data : undefined,
              );
        if (!call) return;
        return Promise.race([
          call,
          new Promise<undefined>((resolve) => setTimeout(resolve, 8000)),
        ]);
      },
      args: [origin, mode, value ?? ""],
    });
    return reply?.result;
  } catch {
    return undefined; // Tab unloaded, navigation, or the isolation gate blocked it.
  }
}

async function viewerTabs() {
  const tabs: { id?: number; url?: string; incognito?: boolean }[] =
    await chrome.tabs.query({ url: `${origin}/*`, status: "complete" });
  return tabs
    .filter(
      (tab) =>
        !tab.incognito && viewerPage(tab.url) && typeof tab.id === "number",
    )
    .map((tab) => ({ tabId: tab.id! }));
}

const validID = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

async function stored() {
  // Never save a credential if extension-local storage is exposed to content scripts.
  await chrome.storage.local.setAccessLevel({
    accessLevel: "TRUSTED_CONTEXTS",
  });
  const result = await chrome.storage.local.get([
    EXT_SESSION,
    INVALID_SESSIONS,
  ]);
  const invalid: string[] = Array.isArray(result[INVALID_SESSIONS])
    ? result[INVALID_SESSIONS].filter(validID)
    : [];
  return { mirror: readSession(result[EXT_SESSION]), invalid };
}

async function syncTab(target: Target) {
  const result = await onViewer(target, "remembered");
  if (result === undefined) return false; // Old viewer or remember gate failed.
  const { mirror, invalid } = await stored();
  let site = readSession(result);
  if (site?.kind === "saved") {
    const id = await credentialID(site.token);
    if (invalid.includes(id)) {
      await onViewer(target, "reject", id);
      site = readSession(await onViewer(target, "remembered"));
      if (
        site?.kind === "saved" &&
        invalid.includes(await credentialID(site.token))
      )
        return false;
    }
  }
  // Missing storage (for example, Chrome cleared site data at exit) is not
  // the same as a clear marker explicitly written by the viewer on sign-out.
  if (
    !site &&
    mirror?.kind === "saved" &&
    !invalid.includes(await credentialID(mirror.token))
  ) {
    site = readSession(await onViewer(target, "restore", mirror));
    if (
      site?.kind === "saved" &&
      invalid.includes(await credentialID(site.token))
    )
      return false;
  }
  if (site && (site.id !== mirror?.id || site.kind !== mirror.kind))
    await chrome.storage.local.set({ [EXT_SESSION]: site });
  return Boolean(site);
}

async function rejectSession(credential: string): Promise<Result> {
  const { mirror, invalid } = await stored();
  const changes: Record<string, unknown> = {
    [INVALID_SESSIONS]: [
      ...invalid.filter((id) => id !== credential),
      credential,
    ].slice(-32),
  };
  if (
    mirror?.kind === "saved" &&
    (await credentialID(mirror.token)) === credential
  )
    changes[EXT_SESSION] = null;
  // Persist the rejection before attempting to reach the viewer. In particular,
  // an unavailable site must not let the mirror restore this bearer later.
  await chrome.storage.local.set(changes);
  const reject = async (target: Target) => {
    await onViewer(target, "reject", credential);
    await syncTab(target);
  };
  const tabs = await viewerTabs();
  if (tabs.length) for (const tab of tabs) await reject(tab);
  else await withViewer((tabId) => reject({ tabId }), true).catch(() => null);
  return {};
}

async function tokenFrom(target: Target, invalid: string[]) {
  const value = await onViewer(target, "session");
  return typeof value === "string" &&
    /^[A-Za-z\d._~+/-]{1,2046}={0,2}$/.test(value) &&
    !invalid.includes(await credentialID(value))
    ? value
    : "";
}

async function currentSession(useRemembered: boolean): Promise<Result> {
  const viewers = await viewerTabs();
  // Always go through the viewer, including when both copies exist. Never hand
  // the mirror directly to capture if the viewer's remember gate is blocked.
  for (const target of viewers) await syncTab(target);
  const { invalid } = await stored();
  const values = await Promise.all(
    viewers.map((target) => tokenFrom(target, invalid)),
  );
  const tokens = [...new Set(values.filter(Boolean))];
  if (tokens.length > 1)
    return {
      error:
        STRINGS.extension.capture.signIn.moreThanOneAreNaAccountIsSigned,
    };
  if (tokens.length) return { token: tokens[0] };
  if (viewers.length || !useRemembered) return {};
  return {
    token:
      (await withViewer(async (tabId) => {
        const target = { tabId };
        await syncTab(target);
        return tokenFrom(target, invalid);
      }, true).catch(() => null)) || undefined,
  };
}

// Do not let simultaneous page notifications, capture reads, or 401 responses
// write an earlier snapshot over a newer mirrored value.
let pending = Promise.resolve();
function queue<T>(run: () => Promise<T>) {
  const result = pending.then(run);
  pending = result.then(
    () => {},
    () => {},
  );
  return result;
}

export function setupAreNaSignIn() {
  chrome.runtime.onInstalled.addListener(() => {
    void chrome.storage.local.remove("upwebToken").catch(() => {});
  });
  chrome.runtime.onMessage.addListener(
    (
      message: {
        upwebAuth?: string;
        credential?: string;
        upwebRememberedChanged?: boolean;
      },
      sender: {
        id?: string;
        url?: string;
        origin?: string;
        documentId?: string;
        frameId?: number;
        tab?: { id?: number; incognito?: boolean };
      },
      reply: (out: Result) => void,
    ) => {
      if (message?.upwebRememberedChanged === true) {
        const tabId = sender.tab?.id;
        if (
          sender.id !== chrome.runtime.id ||
          sender.origin !== origin ||
          sender.frameId !== 0 ||
          !sender.documentId ||
          typeof tabId !== "number" ||
          sender.tab?.incognito ||
          // Chrome remembers the original sender URL after history.replaceState.
          // The document-bound injection still requires the live URL to be /.
          (!viewerPage(sender.url) &&
            new URL(sender.url ?? origin).pathname !== "/oauth")
        )
          return;
        const target = { tabId, documentIds: [sender.documentId] };
        // Only acknowledge that the current gated record was mirrored. Do not
        // return any token, state, or account details to the content script.
        void queue(() => syncTab(target)).then(
          (synced) => reply({ synced }),
          () => reply({ synced: false }),
        );
        return true;
      }
      if (
        !message?.upwebAuth ||
        !sender.url?.startsWith(chrome.runtime.getURL("upweb-control.html?"))
      )
        return;
      if (sender.tab?.incognito) {
        reply({
          error:
            STRINGS.extension.capture.signIn.areNaSignInIsAvailableOnlyIn,
        });
        return;
      }
      const action = message.upwebAuth;
      const credential = message.credential;
      let operation: Promise<Result>;
      if (action === "sign-in") {
        operation = chrome.tabs
          .create({ url: `${REPLAY}#sign-in` })
          .then(() => ({}));
      } else if (action === "read" || action === "read-saved") {
        operation = queue(() => currentSession(action === "read-saved"));
      } else if (action === "rejected" && validID(credential)) {
        operation = queue(() => rejectSession(credential));
      } else return;
      void operation.then(reply, () =>
        reply({
          error: STRINGS.extension.capture.signIn.couldNotReachTheAreNaViewerSign,
        }),
      );
      return true;
    },
  );
}
