import { API, isChannelRef, isID } from "../src/upweb/arena.mjs";

const arenaHosts = new Set(["are.na", "www.are.na"]);

export function identifyChannel(input) {
  const value = input.trim();
  if (isChannelRef(value)) return value;
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      !arenaHosts.has(url.host) ||
      url.username || url.password
    ) return null;
    const [, owner, slug] = /^\/([^/]+)\/([^/]+)\/?$/.exec(url.pathname) ?? [];
    if (!slug || ["block", "search", "developers", "settings"].includes(owner))
      return null;
    const decoded = decodeURIComponent(slug);
    return isChannelRef(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

export async function arenaGET(path, { token, fetcher = fetch, signal, onUnauthorized } = {}) {
  const url = new URL(`${API}${path}`);
  if (url.origin !== "https://api.are.na" || !url.pathname.startsWith("/v3/"))
    throw new Error("Invalid Are.na API endpoint.");
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetcher(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (token && response.status === 401 && !signal?.aborted) onUnauthorized?.(token);
  return response;
}

export const isUpwebPDF = (block) =>
  block?.type === "Attachment" &&
  block.attachment?.content_type === "application/pdf" &&
  [1, "1"].includes(block.metadata?.upweb_version);

export function apiError(response, resource) {
  switch (response.status) {
    case 401:
      return `Are.na rejected this sign-in. Sign in again to ${resource}.`;
    case 403:
      return `This account cannot ${resource}. Search requires Are.na Premium.`;
    case 429:
      return "Are.na is limiting requests. Try again in a minute.";
    default:
      return `Could not ${resource}. Try again shortly.`;
  }
}

export async function resolveChannel(ref, options) {
  if (!isChannelRef(ref)) throw new Error("Enter an Are.na channel URL, slug, or ID.");
  // This is metadata only. The contents are always listed through /search.
  const r = await arenaGET(`/channels/${encodeURIComponent(ref)}`, options);
  if ([403, 404].includes(r.status))
    throw new Error("This channel was not found or your token cannot access it.");
  if (!r.ok) throw new Error(apiError(r, "open the channel"));
  const data = await r.json();
  if (!isID(data?.id)) throw new Error("Are.na did not return a valid channel ID.");
  return { id: String(data.id), title: String(data.title || data.slug || ref) };
}

export const SORTS = Object.freeze({
  score_desc: "Relevance",
  created_at_desc: "Newest first",
  created_at_asc: "Oldest first",
  updated_at_desc: "Recently updated",
  updated_at_asc: "Least recently updated",
  name_asc: "Title: A to Z",
  name_desc: "Title: Z to A",
  connections_count_desc: "Most connected",
  random: "Random",
});
const scopes = new Set(["all", "my", "following"]);
export const hasSort = (value) => Object.hasOwn(SORTS, value);
export const hasScope = (value) => scopes.has(value);

export async function searchArchives(
  { query, channelID, sort, scope, page, seed }, options,
) {
  const params = new URLSearchParams({
    query: query.trim() || "*",
    type: "Attachment",
    ext: "pdf",
    "metadata[upweb_version]": "1",
    sort: hasSort(sort) ? sort : "score_desc",
    scope: hasScope(scope) ? scope : "all",
    page: String(Number.isSafeInteger(page) && page > 0 ? page : 1),
    per: "24",
  });
  if (channelID !== undefined) {
    if (!isID(channelID)) throw new Error("Invalid Are.na channel ID.");
    params.set("channel_id", channelID);
  }
  if (sort === "random" && Number.isSafeInteger(seed) && seed > 0)
    params.set("seed", seed);
  const r = await arenaGET(`/search?${params}`, options);
  if (!r.ok) throw new Error(apiError(r, "search archives"));
  const { data, meta } = await r.json();
  if (!Array.isArray(data)) throw new Error("Are.na did not return search results.");
  return {
    blocks: data.filter((block) => isID(block?.id) && isUpwebPDF(block)),
    meta,
  };
}
