import { API, isChannelRef, isID } from "../src/upweb/arena.mjs";

const arenaHosts = new Set(["are.na", "www.are.na"]);
export const blockPageURL = (id) => isID(id) ? `https://www.are.na/block/${id}` : null;
const avatarHosts = new Set([
  "static.avatars.are.na", "images.are.na", "d2w9rnfcy7mm78.cloudfront.net",
]);

export const identifyUserID = (input) => {
  const value = input.trim();
  return isID(value) ? value : null;
};

function avatarURL(value) {
  if (typeof value !== "string") return null;
  const url = URL.parse(value);
  return url?.protocol === "https:" && avatarHosts.has(url.host) && !url.username && !url.password
    ? url.href : null;
}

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

// Are.na resolves this owner-independent route for both a slug and a numeric ID.
export function channelPageURL(input) {
  const ref = identifyChannel(input);
  return ref ? `https://www.are.na/channel/${encodeURIComponent(ref)}` : null;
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
      return resource === "search archives"
        ? "This account cannot search archives. Search requires Are.na Premium."
        : `This account cannot ${resource}.`;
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

export async function currentProfile(options) {
  if (!options.token) throw new Error("Sign in to Are.na first.");
  const r = await arenaGET("/me", options);
  if (!r.ok) throw new Error(apiError(r, "verify your profile"));
  const data = await r.json();
  const username = [data?.username, data?.slug].find((value) => typeof value === "string" && value.trim())?.trim();
  if (!isID(data?.id) || !username) throw new Error("Are.na did not return a valid profile.");
  return { id: String(data.id), username, avatar: avatarURL(data.avatar) };
}

export async function listOwnedChannels({ userID, page }, options) {
  if (!options.token || !isID(userID)) throw new Error("Sign in to Are.na first.");
  const params = new URLSearchParams({
    type: "Channel", sort: "updated_at_desc", page: String(page), per: "24",
  });
  const r = await arenaGET(`/users/${userID}/contents?${params}`, options);
  if (!r.ok) throw new Error(apiError(r, "list your channels"));
  const { data, meta } = await r.json();
  if (!Array.isArray(data)) throw new Error("Are.na did not return a channel list.");
  const channels = data.filter((channel) =>
    channel?.type === "Channel" && isID(channel.id) &&
    channel.owner?.type === "User" && String(channel.owner.id) === String(userID),
  ).map(({ id, title, slug, visibility }) => ({
    id: String(id), title: typeof title === "string" && title.trim() ? title : String(slug || id),
    slug: isChannelRef(slug) ? slug : null, visibility,
  }));
  return { channels, meta };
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
  { query, channelID, userID, sort, scope, page, seed }, options,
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
  if (userID !== undefined) {
    if (!isID(userID)) throw new Error("Invalid Are.na user ID.");
    params.set("user_id", userID);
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
