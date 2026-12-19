export const SITE_SESSION: string;
export const EXT_SESSION: string;
export const INVALID_SESSIONS: string;
export const SESSION_CHANGED: string;
export const SESSION_SYNCED: string;
export type Remembered =
  | { kind: "saved"; id: string; token: string }
  | { kind: "clear"; id: string };
export function readSession(value: unknown): Remembered | null;
