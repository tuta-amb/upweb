import { API, MAX_CAP, isID } from "../src/upweb/arena.mjs";

const agent = "upweb/0.1 (+https://rwp-na.stag.lol/)";
const zipHeader = [80, 75, 3, 4];
const cacheTTL = 180_000;
const fallbackLimit = 2; // Bound memory and concurrent origin downloads.

class ViewerError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function attachmentURL(value) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.hostname !== "attachments.are.na" ||
    url.port ||
    url.username ||
    url.password
  ) {
    throw new ViewerError(422, "This is not an Are.na attachment URL.");
  }
  return url;
}

export function parseRange(header, size) {
  if (!header) return { from: 0, to: size - 1, partial: false };
  const [, fromText, toText] = /^bytes=(\d*)-(\d*)$/.exec(header) ?? [];
  if (fromText === undefined || (!fromText && !toText)) return null;
  const from = fromText ? Number(fromText) : Math.max(0, size - Number(toText));
  const to = fromText && toText ? Math.min(size - 1, Number(toText)) : size - 1;
  return Number.isSafeInteger(from) &&
    Number.isSafeInteger(to) &&
    from < size &&
    from <= to
    ? { from, to, partial: true }
    : null;
}

async function sliceStream(stream, start, length) {
  if (!stream) throw new ViewerError(502, "The attachment has no data.");
  const reader = stream.getReader();
  const bytes = new Uint8Array(length);
  let position = 0,
    copied = 0;
  try {
    while (copied < length) {
      const { done, value } = await reader.read();
      if (done)
        throw new ViewerError(
          422,
          "The PDF ends before the declared WACZ range.",
        );
      const first = Math.max(0, start - position);
      const part = value.subarray(first, first + length - copied);
      bytes.set(part, copied);
      copied += part.length;
      position += value.length;
    }
    return bytes;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function archiveRoutes({
  fetcher = fetch,
  resolveAttachment = attachmentURL,
} = {}) {
  const catalog = new Map(),
    slices = new Map();

  async function lookup(id) {
    if (!isID(id)) throw new ViewerError(400, "Enter a valid Are.na block ID.");
    const prior = catalog.get(id);
    if (prior?.expires > Date.now()) return prior.promise;
    if (catalog.size >= 128) catalog.delete(catalog.keys().next().value);
    const promise = (async () => {
      const r = await fetcher(`${API}/blocks/${id}`, {
        headers: { "User-Agent": agent },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      if ([403, 404].includes(r.status))
        throw new ViewerError(
          404,
          "This block was not found or is not public.",
        );
      if (r.status === 429)
        throw new ViewerError(
          503,
          "Are.na is limiting requests. Try again in a minute.",
        );
      if (!r.ok) throw new ViewerError(502, "Could not read the Are.na block.");
      const block = await r.json();
      if (block.visibility !== "public")
        throw new ViewerError(
          404,
          "This block was not found or is not public.",
        );
      if (block.state === "processing")
        throw new ViewerError(
          409,
          "Are.na is still processing this block. Try again shortly.",
        );
      if (block.state === "failed")
        throw new ViewerError(422, "Are.na could not process the attachment.");
      const {
        upweb_version,
        wacz_start: start,
        wacz_length: length,
      } = block.metadata ?? {};
      const pdf = block.attachment;
      if (
        block.type !== "Attachment" ||
        !pdf?.url ||
        pdf.content_type !== "application/pdf" ||
        upweb_version !== 1
      )
        throw new ViewerError(
          422,
          "This block does not contain an upweb PDF with a WACZ archive.",
        );
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(length) ||
        start < 5 ||
        length < 4 ||
        start + length > MAX_CAP ||
        (pdf.file_size != null && start + length > pdf.file_size)
      )
        throw new ViewerError(
          422,
          "This block has an invalid WACZ byte range.",
        );
      const source =
        typeof block.source?.url === "string" &&
        /^https?:\/\//i.test(block.source.url)
          ? block.source.url
          : null;
      return {
        id,
        title: block.title || `Block ${id}`,
        url: resolveAttachment(pdf.url),
        source,
        start,
        length,
      };
    })();
    catalog.set(id, { promise, expires: Date.now() + 10_000 });
    promise.catch(() => {
      if (catalog.get(id)?.promise === promise) catalog.delete(id);
    });
    return promise;
  }

  async function data(block, from, to, force = false) {
    const { url, start, length } = block;
    const key = `${url}:${start}:${length}`;
    const cached = slices.get(key);
    if (cached?.expires > Date.now())
      return (await cached.promise).subarray(from, to + 1);
    if (cached) slices.delete(key);
    const first = start + from,
      last = start + to;
    const r = await fetcher(url, {
      headers: {
        "User-Agent": agent,
        Range: `bytes=${first}-${last}`,
        "Accept-Encoding": "identity",
      },
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
    });
    if (
      r.status === 206 &&
      new RegExp(`^bytes ${first}-${last}/(?:\\d+|\\*)$`).test(
        r.headers.get("content-range") || "",
      ) &&
      !["gzip", "br", "deflate", "zstd"].includes(
        r.headers.get("content-encoding"),
      )
    ) {
      if (force) return sliceStream(r.body, 0, to - from + 1);
      return r.body;
    }
    if (r.status !== 200) {
      await r.body?.cancel().catch(() => {});
      throw new ViewerError(
        502,
        "The Are.na CDN did not return the requested PDF bytes.",
      );
    }
    // Some CDN responses ignore Range. Read only up through the WACZ end,
    // cancel the remainder, and keep just the WACZ slice for subsequent requests.
    const current = slices.get(key);
    if (current?.expires > Date.now()) {
      await r.body?.cancel().catch(() => {});
      return (await current.promise).subarray(from, to + 1);
    }
    for (const [k, entry] of slices)
      if (!entry.pending && entry.expires <= Date.now()) slices.delete(k);
    if (slices.size >= fallbackLimit) {
      const evict = [...slices].find(([, entry]) => !entry.pending);
      if (!evict) {
        await r.body?.cancel().catch(() => {});
        throw new ViewerError(
          503,
          "The archive download slots are busy. Try again shortly.",
        );
      }
      slices.delete(evict[0]);
    }
    const promise = sliceStream(r.body, start, length);
    const entry = { pending: true, promise, expires: Date.now() + cacheTTL };
    slices.set(key, entry);
    try {
      return (await promise).subarray(from, to + 1);
    } catch (error) {
      slices.delete(key);
      throw error;
    } finally {
      entry.pending = false;
    }
  }

  return async function archive(request, id, metadataOnly) {
    try {
      const block = await lookup(id);
      if (metadataOnly) {
        const signature = await data(block, 0, 3, true);
        if (!zipHeader.every((value, i) => signature[i] === value))
          throw new ViewerError(
            422,
            "The declared PDF range does not start with a WACZ ZIP.",
          );
        return Response.json(
          {
            id,
            title: block.title,
            source: block.source,
            length: block.length,
          },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
      const range = parseRange(request.headers.get("range"), block.length);
      if (!range)
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${block.length}` },
        });
      const { from, to, partial } = range;
      const headers = {
        "Content-Type": "application/wacz",
        "Accept-Ranges": "bytes",
        "Content-Length": to - from + 1,
        "Cache-Control": "no-store",
      };
      if (partial)
        headers["Content-Range"] = `bytes ${from}-${to}/${block.length}`;
      const body =
        request.method === "HEAD" ? null : await data(block, from, to);
      return new Response(body, { status: partial ? 206 : 200, headers });
    } catch (error) {
      return Response.json(
        {
          error:
            error instanceof ViewerError
              ? error.message
              : "Unable to load the archive. Try again shortly.",
        },
        { status: error.status ?? 502 },
      );
    }
  };
}
