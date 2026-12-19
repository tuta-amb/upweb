export const REPLAY: string;
export const DEFAULT_CAP: number;
export const MAX_CAP: number;
export const isID: (id: unknown) => boolean;
export const isChannelRef: (value: unknown) => boolean;
export function checkSize(pdf: number, wacz: number, cap: number): void;
export function isStorageUploadURL(url: URL): boolean;
export function blockPayload(payload: {
  title: string;
  url: string;
  domain: string;
  channel: string;
  silent: boolean;
  value: string;
  cover: string;
  start: number;
  length: number;
}): object;
export type ChannelSuggestion = {
  slug: string;
  title: string;
  visibility?: string;
  owner?: string;
  owned: boolean;
};
export function arena(
  token: string,
  fetcher?: typeof fetch,
  onUnauthorized?: () => Promise<void>,
): {
  suggestChannels(
    query: string,
    options?: { signal?: AbortSignal; ownedOnly?: boolean },
  ): Promise<{
    items: ChannelSuggestion[];
    premiumSearchUnavailable: boolean;
  }>;
  getChannel(
    slug: string,
  ): Promise<{ id: number; title: string; visibility: string }>;
  getBlock(id: number, signal?: AbortSignal): Promise<Block>;
  uploadAssets(
    pdf: Blob,
    cover: Blob,
    filename: string,
    cap: number,
    options?: {
      onAssetProgress?: (progress: {
        kind: "pdf" | "cover";
        loaded: number;
        total: number;
        confirmed: boolean;
      }) => void;
      put?: (
        url: URL,
        body: Blob,
        signal: AbortSignal,
        progress: (bytes: number) => void,
      ) => Promise<number>;
    },
  ): Promise<[string, string]>;
  createBlock(payload: object): Promise<Block>;
  linkBlock(id: number): Promise<Block>;
};
type Block = {
  id: number;
  title: string;
  type?: string;
  state?: string;
  visibility?: string;
  attachment?: { url?: string; content_type?: string };
  metadata?: Record<string, unknown>;
  description?: { markdown?: string };
};
