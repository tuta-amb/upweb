export const BACKUP_KEY: string;
export const BACKUP_STALE: string;
export const BACKUP_FIELDS: readonly string[];
export const BACKUP_DEFAULTS: Readonly<{
  upwebCap: number;
  upwebStyles: boolean;
  upwebSilent: boolean;
  upwebOwnedChannels: boolean;
}>;
export function backupPrefs(value: unknown): Partial<typeof BACKUP_DEFAULTS>;
