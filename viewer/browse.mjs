import { STRINGS, formatCopy } from "../copy/runtime.mjs";
import { isID } from "../src/upweb/arena.mjs";
import {
  SORTS, blockPageURL, channelPageURL, hasScope, hasSort, identifyChannel, identifyUserID, listOwnedChannels, resolveChannel, searchArchives,
} from "./arena.mjs";

const $ = (id) => document.getElementById(id);
const numbers = new Intl.NumberFormat();
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const coverHosts = new Set(["images.are.na", "d2w9rnfcy7mm78.cloudfront.net"]);
const form = $("browse-form");
let current;

for (const [key, label] of Object.entries(SORTS)) {
  $("browse-sort").add(new Option(label, key));
}

const defaultSort = (view) => view === "channel" ? "created_at_desc" : "score_desc";
const positiveInt = (value) => /^[1-9]\d{0,8}$/.test(value) ? Number(value) : null;
const nextSeed = () => Math.floor(Math.random() * 999_999_998) + 1;

export function browseState(hash) {
  const [view, raw] = hash.split(/\?(.*)/s, 2);
  if (!["search", "channel", "my-channels"].includes(view)) return null;
  const params = new URLSearchParams(raw);
  const sort = params.get("sort");
  const scope = params.get("scope");
  return {
    view,
    ref: view === "channel" ? (params.get("ref") ?? "").slice(0, 300) : "",
    query: (params.get("q") ?? "").slice(0, 300),
    user: (params.get("user") ?? "").slice(0, 300),
    sort: hasSort(sort) ? sort : defaultSort(view),
    scope: hasScope(scope) ? scope : "all",
    page: positiveInt(params.get("page")) ?? 1,
    seed: positiveInt(params.get("seed")),
  };
}

function href({ view, ref, user, query, sort, scope, page, seed }) {
  const params = new URLSearchParams();
  if (view === "channel" && ref) params.set("ref", ref);
  if (user) params.set("user", user);
  if (query) params.set("q", query);
  if (sort && sort !== defaultSort(view)) params.set("sort", sort);
  if (scope && scope !== "all") params.set("scope", scope);
  if (page > 1) params.set("page", page);
  if (sort === "random" && seed) params.set("seed", seed);
  return `#${view}${params.size ? `?${params}` : ""}`;
}

function status(message, error = false) {
  const state = $("browse-state");
  state.textContent = message;
  state.toggleAttribute("data-error", error);
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!current) return;
  const rawRef = $("channel-ref").value.trim();
  const ref = current.view === "channel" ? identifyChannel(rawRef) : "";
  if (current.view === "channel" && !ref) {
    status(STRINGS.viewer.search.enterAnAreNaChannelURLSlugOr, true);
    $("channel-ref").focus();
    return;
  }
  const rawUser = $("browse-user").value.trim();
  const user = identifyUserID(rawUser);
  if (rawUser && !user) {
    status(STRINGS.viewer.search.enterANumericAreNaUserID, true);
    $("browse-user").focus();
    return;
  }
  const sort = $("browse-sort").value;
  const target = href({
    ...current, ref, user, sort, query: $("browse-query").value.trim(),
    scope: $("browse-scope").value, page: 1,
    seed: sort === "random" ? nextSeed() : null,
  });
  if (location.hash === target) window.dispatchEvent(new Event("upweb:refresh"));
  else location.hash = target;
});

function coverURL(block) {
  for (const value of [block.image?.square?.src, block.image?.medium?.src, block.image?.src]) {
    const url = URL.parse(value);
    if (url?.protocol === "https:" && !url.port && !url.username && !url.password
      && coverHosts.has(url.hostname)) return url.href;
  }
  return null;
}

function card(block, index) {
  const item = document.createElement("li");
  const link = document.createElement("a");
  link.href = `#${block.id}`;
  link.className = "result-card";
  const cover = document.createElement("span");
  cover.className = "result-cover";
  const fallback = document.createElement("span");
  fallback.className = "pdf-label";
  fallback.textContent = STRINGS.viewer.search.pDF;
  cover.append(fallback);
  const src = coverURL(block);
  if (src) {
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    img.crossOrigin = "anonymous";
    img.addEventListener("error", () => img.remove(), { once: true });
    img.src = src;
    cover.append(img);
  }
  const label = document.createElement("span");
  label.className = "result-label";
  const title = document.createElement("strong");
  title.id = `result-title-${index}`;
  title.textContent = block.title || block.attachment.filename || formatCopy(STRINGS.viewer.search.blockFallbackTitle, { id: block.id });
  title.title = title.textContent;
  const details = document.createElement("small");
  const date = new Date(block.created_at || NaN);
  const owner = block.user?.name;
  details.textContent = [owner || STRINGS.viewer.search.areNa, !Number.isNaN(+date) && dates.format(date)]
    .filter(Boolean).join(" · ");
  label.append(title, details);
  link.append(cover, label);
  item.append(link);
  const arenaPage = blockPageURL(block.id);
  if (arenaPage) {
    const arenaLink = document.createElement("a");
    arenaLink.className = "result-arena";
    arenaLink.href = arenaPage;
    arenaLink.target = "_blank";
    arenaLink.rel = "noopener noreferrer";
    arenaLink.textContent = STRINGS.viewer.archive.onAreNaLink;
    arenaLink.setAttribute("aria-describedby", title.id);
    item.append(arenaLink);
  }
  return item;
}

function pagination(state, meta) {
  const previous = Number(meta?.prev_page);
  const next = Number(meta?.next_page);
  const hasPrevious = previous > 0 && previous === state.page - 1;
  const hasNext = next === state.page + 1;
  $("pages").hidden = !(hasPrevious || hasNext);
  $("page-label").textContent = formatCopy(STRINGS.viewer.search.pageLabel, { page: numbers.format(state.page) });
  for (const [id, page, enabled] of [
    ["previous-page", previous, hasPrevious], ["next-page", next, hasNext],
  ]) {
    const link = $(id);
    link.hidden = !enabled;
    if (enabled) link.href = href({ ...state, page });
    else link.removeAttribute("href");
  }
}

function channelRow(channel) {
  const item = document.createElement("li");
  const link = document.createElement("a");
  link.href = href({ view: "channel", ref: channel.slug ?? channel.id });
  const title = document.createElement("strong");
  title.textContent = channel.title;
  const details = document.createElement("small");
  const visibility = { public: STRINGS.viewer.search.public, closed: STRINGS.viewer.search.closed, private: STRINGS.viewer.search.private };
  details.textContent = [channel.id, Object.hasOwn(visibility, channel.visibility) && visibility[channel.visibility]]
    .filter(Boolean).join(" · ");
  link.append(title, details);
  item.append(link);
  return item;
}

function showChannelLink(ref) {
  const link = $("channel-arena");
  const target = ref ? channelPageURL(ref) : null;
  link.hidden = !target;
  if (target) link.href = target;
  else link.removeAttribute("href");
}

export function clearBrowseResults() {
  showChannelLink();
  $("results").replaceChildren();
  $("owned-channels").replaceChildren();
}

async function browseMyChannels(state, options) {
  if (!options.token) return status(STRINGS.viewer.search.signInToAreNaToSeeYour);
  status(STRINGS.viewer.search.loadingYourChannels);
  const profile = await options.profile;
  options.signal.throwIfAborted();
  if (!profile) return status(STRINGS.viewer.search.couldNotVerifyYourAreNaAccountOpen, true);
  const { channels, meta } = await listOwnedChannels({ userID: profile.id, page: state.page }, options);
  options.signal.throwIfAborted();
  $("owned-channels").replaceChildren(...channels.map(channelRow));
  status(channels.length
    ? formatCopy(STRINGS.viewer.search.ownedChannelsCount, { count: numbers.format(channels.length), channelLabel: channels.length === 1 ? STRINGS.viewer.search.channel : STRINGS.viewer.search.channels })
    : STRINGS.viewer.search.noChannelsOwnedByThisAccountOn);
  pagination({ view: state.view, page: state.page }, meta);
}

export async function browse(state, options) {
  const channelView = state.view === "channel";
  const ownedView = state.view === "my-channels";
  current = state;
  $("browse-title").textContent = ownedView ? STRINGS.viewer.header.myChannelsLink : channelView ? STRINGS.viewer.search.viewAnAreNaChannel : STRINGS.viewer.search.heading;
  $("browse-note").hidden = ownedView;
  form.hidden = ownedView;
  $("results").hidden = ownedView;
  $("owned-channels").hidden = !ownedView;
  $("channel-field").hidden = !channelView;
  showChannelLink(channelView ? state.ref : null);
  $("channel-ref").value = state.ref;
  $("browse-query").value = state.query;
  $("browse-user").value = state.user;
  $("browse-sort").value = state.sort;
  $("browse-scope").value = state.scope;
  $("pages").hidden = true;
  try {
    if (ownedView) return await browseMyChannels(state, options);
    return await browseArchives(state, options, channelView);
  } catch (error) {
    if (!options.signal.aborted) status(
      error instanceof TypeError ? STRINGS.viewer.search.couldNotConnectToAreNaTryAgain : error.message,
      true,
    );
  }
}

async function browseArchives(state, options, channelView) {
  if (channelView && !state.ref)
    return status(STRINGS.viewer.search.enterAChannelToBrowseItsArchives);
  if (!options.token)
    return status(STRINGS.viewer.search.signInToAreNaToSearchAreNa);
  if (state.sort === "random" && !state.seed) state.seed = nextSeed();
  const userID = state.user ? identifyUserID(state.user) : undefined;
  if (userID === null) return status(STRINGS.viewer.search.enterANumericAreNaUserID, true);
  status(channelView ? STRINGS.viewer.search.openingChannel : STRINGS.viewer.search.searchingAreNa);
  let channelID;
  if (channelView) {
    const ref = identifyChannel(state.ref);
    // A numeric ID already is the search filter; it doesn't need a slug lookup.
    const channel = isID(ref) ? { id: ref, title: formatCopy(STRINGS.viewer.search.channelFallbackTitle, { channel: ref }) } : await resolveChannel(ref, options);
    options.signal.throwIfAborted();
    channelID = channel.id;
    $("browse-title").textContent = channel.title;
    status(STRINGS.viewer.search.searchingChannel);
  }
  const { blocks, meta } = await searchArchives({ ...state, channelID, userID }, options);
  options.signal.throwIfAborted();
  $("results").replaceChildren(...blocks.map(card));
  const count = Number(meta?.total_count);
  const label = blocks.length && Number.isSafeInteger(count) && count >= blocks.length
    ? formatCopy(STRINGS.viewer.search.totalMatches, { shown: numbers.format(blocks.length), total: numbers.format(count), matchLabel: count === 1 ? STRINGS.viewer.search.match : STRINGS.viewer.search.matches })
    : blocks.length ? formatCopy(STRINGS.viewer.search.pageCount, { count: numbers.format(blocks.length) }) : STRINGS.viewer.search.empty;
  status(formatCopy(STRINGS.viewer.search.statusPunctuation, { status: label }));
  pagination(state, meta);
}
