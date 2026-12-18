export function embedArchive(
  pdf: Uint8Array,
  wacz: Uint8Array,
): Promise<{ bytes: Uint8Array; start: number; length: number }>;
