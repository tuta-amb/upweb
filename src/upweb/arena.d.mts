export const DEFAULT_CAP: number;
export const MAX_CAP: number;
export const isID: (id: unknown) => boolean;
export function checkSize(pdf: number, wacz: number, cap: number): void;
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
export function arena(token: string): {
  getChannel(
    slug: string,
  ): Promise<{ id: number; title: string; visibility: string }>;
  getBlock(id: number): Promise<Block>;
  uploadAssets(
    pdf: Blob,
    cover: Blob,
    filename: string,
    cap: number,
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
  attachment?: { url?: string };
  metadata?: Record<string, unknown>;
  description?: { markdown?: string };
};
