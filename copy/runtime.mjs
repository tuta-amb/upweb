import strings from "./strings.json" with { type: "json" };

export const STRINGS = strings;

/**
 * Expand named fields in copy. A double dollar sign renders a literal dollar sign.
 * @param {string} template
 * @param {Record<string, unknown>} fields
 */
export function formatCopy(template, fields) {
  return template.replace(/\$\$|\$([a-zA-Z][a-zA-Z0-9_]*)/g, (token, field) => {
    if (token === "$$") return "$";
    return Object.hasOwn(fields, field) ? `${fields[field]}` : token;
  });
}
