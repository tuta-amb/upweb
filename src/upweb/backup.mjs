import { DEFAULT_CAP, MAX_CAP } from "./arena.mjs";

export const BACKUP_KEY = "upweb.preferences.v1";
export const BACKUP_STALE = "upwebViewerBackupStale";
export const BACKUP_DEFAULTS = Object.freeze({
  upwebCap: DEFAULT_CAP,
  upwebStyles: true,
  upwebSilent: true,
  upwebOwnedChannels: false,
});
export const BACKUP_FIELDS = Object.keys(BACKUP_DEFAULTS);

// Treat site storage as untrusted. Never copy credentials, destinations,
// or recording data across this boundary in either direction.
export function backupPrefs(value) {
  const prefs = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return prefs;
  const { upwebCap } = value;
  if (Number.isSafeInteger(upwebCap) && upwebCap >= 1 && upwebCap <= MAX_CAP)
    prefs.upwebCap = upwebCap;
  for (const field of ["upwebStyles", "upwebSilent", "upwebOwnedChannels"])
    if (typeof value[field] === "boolean") prefs[field] = value[field];
  return prefs;
}
