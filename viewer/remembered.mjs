import { validToken } from "./auth.mjs";

export const SITE_SESSION = "upweb.arena.remembered.v2";
export const EXT_SESSION = "upwebRememberedSession";
export const INVALID_SESSIONS = "upwebRejectedSessions";
export const SESSION_CHANGED = "upweb:remembered-session-changed";
export const SESSION_SYNCED = "upweb:remembered-session-synced";

export function readSession(value) {
  if (!value || !/^[a-f0-9-]{36}$/.test(value.id)) return null;
  if (value.kind === "clear") return { kind: "clear", id: value.id };
  if (value.kind === "saved" && validToken(value.token))
    return { kind: "saved", id: value.id, token: value.token };
  return null;
}
