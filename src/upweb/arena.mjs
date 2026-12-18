export const API = "https://api.are.na/v3";
export const REPLAY = "https://rwp-na.stag.lol/";
// A configurable client guardrail, not a claim about Are.na's PDF maximum.
export const DEFAULT_CAP = 50_000_000;
export const MAX_CAP = 250_000_000;
const COVER_CAP = 25_000_000;
export const isID = (id) => /^[1-9]\d{0,14}$/.test(String(id));

export function checkSize(pdf, wacz, cap) {
  if (!Number.isSafeInteger(cap) || cap < 1 || cap > MAX_CAP)
    throw new Error("Invalid PDF size cap.");
  if (pdf + wacz > cap)
    throw new Error(
      `PDF plus WACZ exceeds the configured ${cap.toLocaleString()} byte cap. Save the original WACZ locally or make a smaller capture.`,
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
  if (!/^[a-z0-9][a-z0-9_-]{0,239}$/i.test(String(channel)))
    throw new Error("Enter an Are.na channel slug or ID.");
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
  if (!isID(id)) throw new Error("Are.na did not return a valid block ID.");
  return `View the full web archive in your browser [here](${REPLAY}#${id})`;
}

function putUrl(u) {
  const url = new URL(u);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !/^s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(url.hostname) ||
    !url.pathname.startsWith("/arena_images-temp/")
  )
    throw new Error("Are.na returned an unexpected upload host.");
  return url;
}

export function arena(token, fetcher = fetch) {
  async function api(path, method, data) {
    const r = await fetcher(`${API}${path}`, {
      method,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if (!r.ok)
      throw new Error(
        `Are.na ${method} ${path} returned HTTP ${r.status}${
          r.status === 413 ? " (file rejected as too large)" : ""
        }.`,
      );
    return r.json();
  }
  return {
    getChannel: (slug) => api(`/channels/${encodeURIComponent(slug)}`, "GET"),
    getBlock: (id) => api(`/blocks/${id}`, "GET"),
    async uploadAssets(pdf, cover, filename, cap) {
      checkSize(pdf.size, 0, cap);
      if (cover.size > COVER_CAP)
        throw new Error("The cover exceeds Are.na’s 25 MB image limit.");
      const files = [pdf, cover].map((blob, i) => ({
        filename: i ? "cover.png" : filename,
        content_type: blob.type,
      }));
      const signed = (await api("/uploads/presign", "POST", { files })).files;
      if (!Array.isArray(signed) || signed.length !== files.length)
        throw new Error("Are.na did not return both upload URLs.");
      return Promise.all(
        signed.map(async (item, i) => {
          const signedURL = putUrl(item.upload_url);
          if (
            item.content_type !== files[i].content_type ||
            typeof item.key !== "string" ||
            !item.key.startsWith("uploads/")
          )
            throw new Error("Unexpected Are.na upload response.");
          const response = await fetcher(signedURL, {
            method: "PUT",
            headers: { "Content-Type": item.content_type },
            body: [pdf, cover][i],
            redirect: "error",
            credentials: "omit",
            signal: AbortSignal.timeout(180_000),
          });
          if (!response.ok)
            throw new Error(
              `Are.na storage rejected ${files[i].filename} (HTTP ${response.status}).`,
            );
          return `https://s3.amazonaws.com/arena_images-temp/${item.key
            .split("/")
            .map(encodeURIComponent)
            .join("/")}`;
        }),
      );
    },
    createBlock: (payload) => api("/blocks", "POST", payload),
    linkBlock: (id) =>
      api(`/blocks/${id}`, "PUT", { description: replayDescription(id) }),
  };
}
