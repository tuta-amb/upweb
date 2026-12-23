import { STRINGS, formatCopy } from "../../copy/runtime.mjs";
export const API = "https://api.are.na/v3";
export const REPLAY = "https://rwp-na.stag.lol/";
// Decimal MB, also used to bound archive reads in the viewer.
export const MAX_CAP = 250_000_000;
export const DEFAULT_CAP = MAX_CAP;
const COVER_CAP = 25_000_000;
export const isID = (id) => /^[1-9]\d{0,14}$/.test(String(id));
export const isChannelRef = (value) =>
  typeof value === "string" && /^[a-z0-9_-]{1,240}$/i.test(value);

export function checkSize(pdf, wacz, cap) {
  if (!Number.isSafeInteger(cap) || cap < 1 || cap > MAX_CAP)
    throw new Error(STRINGS.extension.capture.areNa.invalidPDFSizeCap);
  if (pdf + wacz > cap)
    throw new Error(
      formatCopy(STRINGS.extension.capture.areNa.packagedPdfExceedsCap, { byteCap: cap.toLocaleString() }),
    );
}

export function blockPayload({
  title,
  url,
  domain,
  channel,
  silent,
  value,
  cover,
  start,
  length,
}) {
  if (!isChannelRef(channel))
    throw new Error(STRINGS.extension.capture.areNa.enterAnAreNaChannelSlugOrID);
  return {
    value,
    cover_url: cover,
    title,
    original_source_url: url,
    original_source_title: domain,
    channel_ids: [isID(channel) ? Number(channel) : channel],
    silent,
    metadata: { upweb_version: 1, wacz_start: start, wacz_length: length },
  };
}

export function replayDescription(id) {
  if (!isID(id)) throw new Error(STRINGS.extension.capture.areNa.areNaDidNotReturnAValidBlock);
  return formatCopy(STRINGS.extension.capture.areNaReplayLink, { viewerUrl: REPLAY, blockId: id });
}

export function isStorageUploadURL(url) {
  return (
    url.protocol === "https:" &&
    !url.port &&
    !url.hash &&
    !url.username &&
    !url.password &&
    /^s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(url.hostname) &&
    url.pathname.startsWith("/arena_images-temp/")
  );
}

function putUrl(u) {
  const url = new URL(u);
  if (!isStorageUploadURL(url))
    throw new Error(STRINGS.extension.capture.areNa.areNaReturnedAnUnexpectedUploadHost);
  return url;
}

const fold = (value) =>
  value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const isOwned = (channel, id) =>
  channel.owner?.type === "User" && channel.owner.id === id;

export function arena(token, fetcher = fetch, onUnauthorized) {
  let ownedCatalog;
  let premiumSearchUnavailable = false;
  async function api(path, method, data, signal) {
    const r = await fetcher(`${API}${path}`, {
      method,
      credentials: "omit",
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
        : AbortSignal.timeout(30_000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if (r.status === 401 && onUnauthorized) await onUnauthorized();
    if (!r.ok)
      throw Object.assign(
        new Error(
          formatCopy(STRINGS.extension.capture.areNa.requestFailed, { method, path: path.split("?")[0], status: r.status, detail: r.status === 413 ? STRINGS.extension.capture.areNa.fileRejectedAsTooLarge : "" }),
        ),
        { status: r.status },
      );
    return r.json();
  }
  async function readOwnedChannels() {
    const me = await api("/me", "GET");
    if (!isID(me.id)) throw new Error(STRINGS.extension.capture.areNa.areNaDidNotIdentifyThisAccount);
    const channels = [];
    for (let page = 1; page <= 100; page++) {
      const { data, meta } = await api(
        `/users/${me.id}/contents?type=Channel&per=100&page=${page}`,
        "GET",
      );
      channels.push(...data.filter((channel) => isOwned(channel, me.id)));
      if (meta?.next_page !== page + 1) break;
    }
    return { id: me.id, channels };
  }

  return {
    async suggestChannels(query, { signal, ownedOnly = false } = {}) {
      ownedCatalog ??= readOwnedChannels().catch((error) => {
        ownedCatalog = undefined;
        throw error;
      });
      const terms = fold(query).split(/\s+/).filter(Boolean);
      const catalog = ownedCatalog;
      const search = async () => {
        if (ownedOnly || !terms.length || premiumSearchUnavailable) return [];
        const params = new URLSearchParams({
          query,
          type: "Channel",
          per: "24",
        });
        try {
          return (await api(`/search?${params}`, "GET", undefined, signal))
            .data;
        } catch (error) {
          if (error.status !== 403) throw error;
          premiumSearchUnavailable = true;
          return [];
        }
      };
      const [{ id, channels }, results] = await Promise.all([
        catalog,
        search(),
      ]);
      signal?.throwIfAborted();
      const matches = channels.filter((channel) => {
        const text = fold(`${channel.title} ${channel.slug}`);
        return terms.every((term) => text.includes(term));
      });
      const unique = new Map();
      for (const item of [...matches, ...results]) {
        if (
          item.type !== "Channel" ||
          item.state !== "available" ||
          !isID(item.id) ||
          !isChannelRef(item.slug) ||
          typeof item.title !== "string" ||
          unique.has(item.id)
        )
          continue;
        unique.set(item.id, {
          slug: item.slug,
          title: item.title,
          visibility: item.visibility,
          owner: item.owner?.name,
          owned: isOwned(item, id),
        });
      }
      const items = [...unique.values()];
      return {
        items: [
          ...items.filter((item) => item.owned),
          ...items.filter((item) => !item.owned),
        ].slice(0, 8),
        premiumSearchUnavailable,
      };
    },
    getChannel: (slug) => api(`/channels/${encodeURIComponent(slug)}`, "GET"),
    getBlock: (id, signal) => api(`/blocks/${id}`, "GET", undefined, signal),
    async uploadAssets(pdf, cover, filename, cap, options = {}) {
      checkSize(pdf.size, 0, cap);
      if (cover.size > COVER_CAP)
        throw new Error(STRINGS.extension.capture.areNa.theCoverExceedsAreNaS25MB);
      const blobs = [pdf, cover];
      const files = blobs.map((blob, i) => ({
        filename: i ? "cover.png" : filename,
        content_type: blob.type,
      }));
      const signed = (await api("/uploads/presign", "POST", { files })).files;
      if (!Array.isArray(signed) || signed.length !== files.length)
        throw new Error(STRINGS.extension.capture.areNa.areNaDidNotReturnBothUploadURLs);
      const assets = signed.map((item, i) => {
        const url = putUrl(item.upload_url);
        if (
          item.content_type !== files[i].content_type ||
          typeof item.key !== "string" ||
          !item.key.startsWith("uploads/")
        )
          throw new Error(STRINGS.extension.capture.areNa.unexpectedAreNaUploadResponse);
        return {
          url,
          value: `https://s3.amazonaws.com/arena_images-temp/${item.key
            .split("/")
            .map(encodeURIComponent)
            .join("/")}`,
        };
      });
      const put =
        options.put ??
        (async (url, blob, signal) => {
          const response = await fetcher(url, {
            method: "PUT",
            headers: { "Content-Type": blob.type },
            body: blob,
            redirect: "error",
            credentials: "omit",
            signal,
          });
          return response.status;
        });
      const kinds = ["pdf", "cover"];
      const loaded = [0, 0];
      const controller = new AbortController();
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(180_000),
      ]);
      const report = (i, confirmed = false) =>
        options.onAssetProgress?.({
          kind: kinds[i],
          loaded: loaded[i],
          total: blobs[i].size,
          confirmed,
        });
      const advance = (i, bytes) => {
        if (signal.aborted || !Number.isFinite(bytes)) return;
        const next = Math.min(blobs[i].size, bytes);
        if (next <= loaded[i]) return;
        loaded[i] = next;
        report(i);
      };
      try {
        return await Promise.all(
          assets.map(async ({ url, value }, i) => {
            report(i);
            const status = await put(url, blobs[i], signal, (n) =>
              advance(i, n),
            );
            if (status < 200 || status >= 300)
              throw new Error(
                formatCopy(STRINGS.extension.capture.areNa.storageRejected, { file: files[i].filename, status }),
              );
            signal.throwIfAborted();
            loaded[i] = blobs[i].size;
            report(i, true);
            return value;
          }),
        );
      } catch (error) {
        // A failed asset makes the pair unusable. Cancel the other PUT too.
        controller.abort();
        throw error;
      }
    },
    createBlock: (payload) => api("/blocks", "POST", payload),
    linkBlock: (id) =>
      api(`/blocks/${id}`, "PUT", { description: replayDescription(id) }),
  };
}
