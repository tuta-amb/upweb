const strings = require("./strings.json");

const marker = /\{\{copy:([a-zA-Z][a-zA-Z0-9]*(?:\.[a-zA-Z][a-zA-Z0-9]*)+)\}\}/g;
const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function lookup(key) {
  const value = key.split(".").reduce((entry, segment) =>
    entry && typeof entry === "object" && Object.hasOwn(entry, segment) ? entry[segment] : undefined,
  strings);
  if (typeof value !== "string") throw new Error(`Unknown UI copy key: ${key}`);
  return value;
}

// Markers only stand for text or quoted attributes, never HTML or URLs used as
// navigation targets. Encode edits on the way into the built document.
function renderCopyHtml(html) {
  if (html.replace(marker, "").includes("{{copy:")) throw new Error("Malformed UI copy marker");
  return html.replace(marker, (_match, key) => lookup(key).replace(/[&<>"']/g, (c) => entities[c]));
}

function renderCopyJson(_key, value) {
  return typeof value === "string" ? value.replace(marker, (_match, key) => lookup(key)) : value;
}

module.exports = { renderCopyHtml, renderCopyJson };
