import { STRINGS } from "../../copy/runtime.mjs";
import { REPLAY } from "./arena.mjs";
import {
  BACKUP_DEFAULTS,
  BACKUP_FIELDS,
  BACKUP_KEY,
  BACKUP_STALE,
  backupPrefs,
} from "./backup.mjs";

type Action = "auto" | "enable" | "restore" | "forget" | "refresh";
type ViewerAction = "read" | "write" | "clear";
type Result = {
  enabled: boolean;
  clearPending?: boolean;
  restored?: boolean;
  error?: string;
};
const FLAG = "upwebViewerBackup";
let lastMirrored: string | undefined;
const viewerOrigin = new URL(REPLAY).origin;

export function viewerPage(url?: string) {
  if (!url) return false;
  const parsed = new URL(url);
  return parsed.origin === viewerOrigin && parsed.pathname === "/";
}

function waitForViewer(id: number) {
  return new Promise<void>((resolve, reject) => {
    function finish(ready: boolean) {
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(onUpdate);
      chrome.tabs.onRemoved.removeListener(onRemoval);
      if (ready) resolve();
      else reject(new Error(STRINGS.extension.capture.backup.couldNotOpenRwpNaForSettings));
    }
    const onUpdate = (
      updated: number,
      change: { status?: string },
      tab: { url?: string },
    ) => {
      if (updated === id && change.status === "complete" && viewerPage(tab.url))
        finish(true);
    };
    const onRemoval = (removed: number) => {
      if (removed === id) finish(false);
    };
    const timeout = setTimeout(() => finish(false), 7000);
    chrome.tabs.onUpdated.addListener(onUpdate);
    chrome.tabs.onRemoved.addListener(onRemoval);
    void chrome.tabs.get(id).then(
      (tab: { status?: string; url?: string }) => {
        if (tab.status === "complete" && viewerPage(tab.url)) finish(true);
      },
      () => finish(false),
    );
  });
}

export async function withViewer<T>(
  run: (tabId: number) => Promise<T>,
  open: boolean,
) {
  const viewers: { id?: number; url?: string; incognito?: boolean }[] =
    await chrome.tabs.query({ url: `${viewerOrigin}/*`, status: "complete" });
  let id = viewers.find((tab) => !tab.incognito && viewerPage(tab.url))?.id;
  let temporary: number | undefined;
  try {
    if (id === undefined) {
      if (!open) return null;
      const tab = await chrome.tabs.create({
        url: REPLAY,
        active: false,
      });
      if (typeof tab.id !== "number") throw new Error(STRINGS.extension.capture.backup.couldNotOpenRwpNa);
      const tabId = Number(tab.id);
      temporary = id = tabId;
      await waitForViewer(tabId);
    }
    return await run(id);
  } finally {
    if (temporary !== undefined) {
      const tab = await chrome.tabs.get(temporary).catch(() => null);
      if (
        tab &&
        !tab.active &&
        (!tab.pendingUrl || tab.pendingUrl === REPLAY) &&
        (tab.url === "about:blank" || tab.url === REPLAY)
      )
        await chrome.tabs.remove(temporary).catch(() => {});
    }
  }
}

async function onViewer(action: ViewerAction, data = "", open = true) {
  return withViewer(async (id) => {
    // The isolated world can access this site's storage without giving its
    // scripts a message bridge to the extension or changing the hosted viewer.
    const [injected] = await chrome.scripting.executeScript({
      target: { tabId: id },
      world: "ISOLATED",
      func: (
        origin: string,
        key: string,
        mode: ViewerAction,
        payload: string,
      ) => {
        if (location.origin !== origin || location.pathname !== "/") return;
        if (mode === "write") {
          localStorage.setItem(key, payload);
          return "ok";
        }
        if (mode === "clear") {
          localStorage.removeItem(key);
          return "ok";
        }
        const saved = localStorage.getItem(key);
        return saved && saved.length <= 4096 ? saved : null;
      },
      args: [viewerOrigin, BACKUP_KEY, action, data],
    });
    if (injected?.result === undefined)
      throw new Error(STRINGS.extension.capture.backup.couldNotReachRwpNaSettingsStorage);
    return injected.result as string | null;
  }, open);
}

async function run(action: Action): Promise<Result> {
  const saved = await chrome.storage.local.get([...BACKUP_FIELDS, FLAG]);
  const enabled = saved[FLAG] === true;
  const clearPending = saved[FLAG] === "delete";
  if (action === "auto" || action === "restore") {
    if (
      action === "auto" &&
      (enabled || clearPending || BACKUP_FIELDS.some((field) => field in saved))
    )
      return { enabled, clearPending };
    const raw = await onViewer("read", "", action === "restore");
    let restored: ReturnType<typeof backupPrefs> = {};
    try {
      if (raw) restored = backupPrefs(JSON.parse(raw));
    } catch {
      // Treat junk on the website as no usable backup.
    }
    if (!Object.keys(restored).length)
      return { enabled, clearPending, restored: false };
    if (action === "auto") {
      const current = await chrome.storage.local.get([...BACKUP_FIELDS, FLAG]);
      if (Object.keys(current).length)
        return { enabled: current[FLAG] === true };
    }
    lastMirrored = JSON.stringify({ ...BACKUP_DEFAULTS, ...restored });
    await chrome.storage.local.set({ ...restored, [FLAG]: true });
    return { enabled: true, restored: true };
  }
  if (action === "forget") {
    await chrome.storage.local.set({ [FLAG]: "delete" });
    await onViewer("clear");
    lastMirrored = undefined;
    await chrome.storage.local.remove([FLAG, BACKUP_STALE]);
    return { enabled: false };
  }
  if (action === "enable" || enabled) {
    const data = JSON.stringify({ ...BACKUP_DEFAULTS, ...backupPrefs(saved) });
    if (action === "enable" || data !== lastMirrored) {
      try {
        await onViewer("write", data);
      } catch (error) {
        if (enabled) await chrome.storage.local.set({ [BACKUP_STALE]: true });
        throw error;
      }
      lastMirrored = data;
    }
    if (action === "enable") await chrome.storage.local.set({ [FLAG]: true });
    await chrome.storage.local.remove(BACKUP_STALE);
    return { enabled: true };
  }
  return { enabled: false };
}

// Serialize writes, restores, and clearing across all capture windows.
let pending = Promise.resolve();
function queue(action: Action) {
  const result = pending.then(() => run(action));
  pending = result.then(
    () => {},
    () => {},
  );
  return result;
}

export function setupViewerBackup() {
  // Content scripts cannot inspect extension storage directly. Only opt-in
  // backup publishes nonsensitive preferences to the viewer origin.
  void chrome.storage.local
    .setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
    .catch(() => {});
  chrome.runtime.onInstalled.addListener(({ reason }: { reason: string }) => {
    if (reason === "install") void queue("auto").catch(() => {});
  });
  chrome.runtime.onMessage.addListener(
    (
      message: { upwebBackup?: Action },
      sender: { url?: string },
      reply: (out: Result) => void,
    ) => {
      const action = message?.upwebBackup;
      if (
        !sender.url?.startsWith(chrome.runtime.getURL("upweb-control.html?")) ||
        !action ||
        !["auto", "enable", "restore", "forget"].includes(action)
      )
        return;
      void queue(action).then(reply, async () => {
        const state = await chrome.storage.local.get(FLAG);
        reply({
          enabled: state[FLAG] === true,
          clearPending: state[FLAG] === "delete",
          error:
            STRINGS.extension.capture.backup.couldNotReachBackupStorageOnRwp,
        });
      });
      return true;
    },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  chrome.storage.onChanged.addListener((changes: object, area: string) => {
    if (area !== "local" || !BACKUP_FIELDS.some((field) => field in changes))
      return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      void queue("refresh").catch(() => {});
    }, 100);
  });
}
