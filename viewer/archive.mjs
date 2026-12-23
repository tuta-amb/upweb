import { STRINGS, formatCopy } from "../copy/runtime.mjs";
import { MAX_CAP, isID } from "../src/upweb/arena.mjs";
import { arenaGET, isUpwebPDF } from "./arena.mjs";

function attachmentURL(value) {
  const url = URL.parse(value);
  if (
    url?.origin !== "https://attachments.are.na" ||
    url.username ||
    url.password
  ) {
    throw new Error(STRINGS.viewer.archive.thisIsNotAnAreNaAttachmentURL);
  }
  return url;
}

function s3Mirror(cdn, id, proxy) {
  // Image and cover URLs use different hosts and buckets. Only mirror known
  // PDF attachment keys, never arbitrary URLs supplied by a block.
  const [, blockId] = /^\/(\d+)\/[a-f\d]{32}\.pdf$/i.exec(cdn.pathname) ?? [];
  if (blockId !== id || !/^\/(?:[\w-]+\/)+$/.test(proxy)) return null;
  return `${proxy}${cdn.pathname.slice(1)}`;
}

function hasExactRange(response, first, last) {
  const [, start, end, total] =
    /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(
      response.headers.get("Content-Range") ?? "",
    ) ?? [];
  const length = response.headers.get("Content-Length");
  const encoding = response.headers.get("Content-Encoding");
  return (
    response.status === 206 &&
    Number(start) === first &&
    Number(end) === last &&
    (total === "*" || Number(total) > last) &&
    (length === null || Number(length) === last - first + 1) &&
    (encoding === null || encoding.toLowerCase() === "identity")
  );
}

function totalFromRange(response) {
  const total = Number(
    response.headers.get("Content-Range")?.split("/").at(-1),
  );
  return Number.isSafeInteger(total) && total > 0 ? total : null;
}

async function readSlice(response, start, length, signal, onProgress) {
  if (!response.body) throw new Error(STRINGS.viewer.archive.theAttachmentHasNoData);
  const reader = response.body.getReader();
  const bytes = new Uint8Array(length);
  let skip = start,
    copied = 0;
  // A full PDF response may have bytes after the WACZ that replay won't
  // download. Measure only the bytes we need, including any skipped prefix.
  const total = start + length;
  const progress = () => onProgress?.({ phase: "download", received: start - skip + copied, total });
  try {
    progress();
    while (copied < length) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) throw new Error(STRINGS.viewer.archive.thePDFEndsBeforeTheDeclaredWACZ);
      const offset = Math.min(value.length, skip);
      skip -= offset;
      const part = value.subarray(offset, offset + length - copied);
      bytes.set(part, copied);
      copied += part.length;
      progress();
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  if (bytes[0] !== 80 || bytes[1] !== 75 || bytes[2] !== 3 || bytes[3] !== 4) {
    throw new Error(STRINGS.viewer.archive.theDeclaredPDFRangeDoesNotStart);
  }
  return new Blob([bytes], { type: "application/wacz" });
}

export async function openArchive(
  id,
  { fetcher = fetch, token, onUnauthorized, onProgress, proxy = "", signal = new AbortController().signal } = {},
) {
  if (!isID(id)) throw new Error(STRINGS.viewer.archive.enterAValidAreNaBlockID);
  const request = (url, timeout, headers) =>
    fetcher(url, {
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    });
  onProgress?.({ phase: "block" });
  const r = await arenaGET(`/blocks/${id}`, { token, fetcher, signal, onUnauthorized });
  const unavailable = token
    ? STRINGS.viewer.archive.thisBlockWasNotFoundOrYour
    : STRINGS.viewer.archive.thisBlockWasNotFoundOrIs;
  if (r.status === 401 && token)
    throw new Error(STRINGS.viewer.archive.areNaRejectedThisSignInSignIn);
  if ([401, 403, 404].includes(r.status)) throw new Error(unavailable);
  if (r.status === 429)
    throw new Error(STRINGS.viewer.archive.areNaIsLimitingRequestsTryAgainIn);
  if (!r.ok) throw new Error(STRINGS.viewer.archive.couldNotReadTheAreNaBlock);
  const block = await r.json();
  if (!token && block.visibility !== "public") throw new Error(unavailable);
  if (block.state === "processing")
    throw new Error(
      STRINGS.viewer.archive.areNaIsStillProcessingThisBlockTry,
    );
  if (block.state === "failed")
    throw new Error(STRINGS.viewer.archive.areNaCouldNotProcessTheAttachment);
  const {
    wacz_start: start,
    wacz_length: length,
  } = block.metadata ?? {};
  const pdf = block.attachment;
  if (
    !isUpwebPDF(block) || !pdf?.url
  ) {
    throw new Error(
      STRINGS.viewer.archive.thisBlockDoesNotContainAnUpweb,
    );
  }
  const end = start + length;
  const fileSize = Number(pdf.file_size);
  let pdfSize =
    Number.isSafeInteger(fileSize) && fileSize > 0 ? fileSize : null;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(length) ||
    start < 5 ||
    length < 4 ||
    end > MAX_CAP ||
    (pdfSize !== null && end > pdfSize)
  ) {
    throw new Error(STRINGS.viewer.archive.thisBlockHasAnInvalidWACZByte);
  }
  const cdn = attachmentURL(pdf.url);
  // The public mirror is never used for private files. The CDN gets the exact
  // attachment URL returned by the API, never the API bearer.
  const mirror = block.visibility === "public" && s3Mirror(cdn, String(id), proxy);
  const headers = { Range: `bytes=${start}-${end - 1}` };
  let archive;
  if (mirror) {
    try {
      onProgress?.({ phase: "connect" });
      const r = await request(mirror, 90_000, headers);
      if (hasExactRange(r, start, end - 1)) {
        archive = await readSlice(r, 0, length, signal, onProgress);
        pdfSize = totalFromRange(r) ?? pdfSize;
      } else void r.body?.cancel().catch(() => {});
    } catch {
      signal.throwIfAborted();
      // The same-origin S3 mount is optional. Use Are.na directly on failure.
    }
  }
  if (!archive) {
    onProgress?.({ phase: mirror ? "retry" : "connect" });
    const r = await request(cdn, 120_000, headers);
    if (hasExactRange(r, start, end - 1)) {
      archive = await readSlice(r, 0, length, signal, onProgress);
      pdfSize = totalFromRange(r) ?? pdfSize;
    } else if (r.status === 200)
      archive = await readSlice(r, start, length, signal, onProgress);
    else {
      void r.body?.cancel().catch(() => {});
      throw new Error(
        [401, 403, 404].includes(r.status) && block.visibility !== "public"
          ? STRINGS.viewer.archive.areNaGrantedAccessToTheBlockBut
          : STRINGS.viewer.archive.theAreNaCDNDidNotReturnThe,
      );
    }
  }
  let original;
  const originalPDF = () => original ??= (async () => {
    const response = await request(cdn, 120_000);
    if (response.status !== 200 || !response.body) throw new Error(STRINGS.viewer.archive.couldNotDownloadTheOriginalPDF);
    const reader = response.body.getReader();
    const parts = [];
    let size = 0;
    try {
      while (true) {
        signal.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_CAP) throw new Error(STRINGS.viewer.archive.thePDFIsTooLargeToDownload);
        parts.push(value);
      }
    } finally { void reader.cancel().catch(() => {}); }
    const blob = new Blob(parts, { type: "application/pdf" });
    if (size < end || (pdfSize !== null && size !== pdfSize) || await blob.slice(0, 5).text() !== "%PDF-") {
      throw new Error(STRINGS.viewer.archive.theAttachmentDidNotMatchTheOriginal);
    }
    return blob;
  })().catch((error) => { original = undefined; throw error; });
  return {
    originalPDF,
    title: block.title || formatCopy(STRINGS.viewer.archive.blockFallbackTitle, { blockId: id }),
    source:
      typeof block.source?.url === "string" &&
      /^https?:\/\//i.test(block.source.url)
        ? block.source.url
        : null,
    archive,
    pdfSize,
  };
}
