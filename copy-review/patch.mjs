const fieldToken = /⟪([1-9]\d*)⟫/g;
const escapeMarkup = (text) => text.replace(/[&<>"'`$\\\r\n]/g, (c) => `&#${c.codePointAt(0)};`);
const escapeTemplate = (text) => JSON.stringify(text).slice(1, -1).replace(/`|\$\{/g, '\\$&');

export function validation(entry, replacement) {
  if (typeof replacement !== 'string') return 'Enter text.';
  if (replacement.length > 8000) return 'Use 8,000 characters or fewer.';
  if (replacement.includes('\0')) return 'Remove the null character.';
  const want = entry.slots?.length ?? 0;
  const slots = [...replacement.matchAll(fieldToken)].map((match) => Number(match[1]));
  if (want !== slots.length || new Set(slots).size !== want || slots.some((slot) => slot > want)) {
    return want ? `Keep each field (${Array.from({ length: want }, (_, i) => `⟪${i + 1}⟫`).join(', ')}) once.` : 'This string does not have any fields.';
  }
  return '';
}

export function groupEntries(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = entry.group ?? entry.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return groups;
}

function replacements(source, entries) {
  const roots = [];
  const stack = [];
  for (const { entry, text } of entries.sort((a, b) => a.entry.start - b.entry.start || b.entry.end - a.entry.end)) {
    const item = { ...entry, text, children: [] };
    while (stack.length && stack.at(-1).end <= item.start) stack.pop();
    const parent = stack.at(-1);
    if (parent) {
      if (!parent.slots?.some(({ start, end }) => start <= item.start && end >= item.end)) {
        throw new Error(`These edits overlap: ${parent.path}:${parent.line} and ${item.path}:${item.line}`);
      }
      parent.children.push(item);
    } else roots.push(item);
    stack.push(item);
  }
  function render(item) {
    if (!item.quote) return escapeMarkup(item.text);
    if (item.quote !== '`') return JSON.stringify(item.text);
    const fragments = item.text.split(fieldToken);
    let out = '`';
    for (let i = 0; i < fragments.length; i++) {
      if (i % 2 === 0) out += escapeTemplate(fragments[i]);
      else {
        const { start, end } = item.slots[Number(fragments[i]) - 1];
        out += '${' + slice(start, end, item.children.filter((c) => start <= c.start && end >= c.end)) + '}';
      }
    }
    return out + '`';
  }
  function slice(start, end, items) {
    let out = '';
    for (const item of items) {
      out += source.slice(start, item.start) + render(item);
      start = item.end;
    }
    return out + source.slice(start, end);
  }
  return roots.map((item) => ({ start: item.start, end: item.end, value: render(item) }));
}

function diffFile(path, source, changes) {
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const at = [0];
  for (const line of lines) at.push(at.at(-1) + line.length);
  const numberAt = (offset) => at.findIndex((p) => p > offset) - 1;
  const windows = [];
  for (const change of changes) {
    const lo = Math.max(0, numberAt(change.start) - 3);
    const hi = Math.min(lines.length, numberAt(change.end - 1) + 4);
    if (windows.length && lo <= windows.at(-1).hi) {
      windows.at(-1).hi = hi;
      windows.at(-1).changes.push(change);
    } else windows.push({ lo, hi, changes: [change] });
  }
  const lineText = (line, prefix) => prefix + line + (line.endsWith('\n') ? '' : '\n\\ No newline at end of file\n');
  let result = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n`;
  let delta = 0;
  for (const { lo, hi, changes: edits } of windows) {
    const before = lines.slice(lo, hi);
    let updated = '', offset = at[lo];
    for (const { start, end, value } of edits) {
      updated += source.slice(offset, start) + value;
      offset = end;
    }
    updated += source.slice(offset, at[hi]);
    const after = updated.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    let lead = 0, trail = 0;
    while (lead < Math.min(before.length, after.length) && before[lead] === after[lead]) lead++;
    while (trail < Math.min(before.length, after.length) - lead && before.at(-1 - trail) === after.at(-1 - trail)) trail++;
    if (lead === before.length && lead === after.length) continue;
    const nextStart = lo + delta;
    result += `@@ -${lo + 1},${before.length} +${nextStart + 1},${after.length} @@\n`;
    result += before.slice(0, lead).map((v) => lineText(v, ' ')).join('');
    result += before.slice(lead, before.length - trail).map((v) => lineText(v, '-')).join('');
    result += after.slice(lead, after.length - trail).map((v) => lineText(v, '+')).join('');
    if (trail) result += before.slice(-trail).map((v) => lineText(v, ' ')).join('');
    delta += after.length - before.length;
  }
  return delta === 0 && !result.includes('\n@@ ') ? '' : result;
}

export function buildPatch(catalog, drafts) {
  const files = new Map();
  for (const [key, entries] of groupEntries(catalog.entries)) {
    if (!Object.hasOwn(drafts, key)) continue;
    const text = drafts[key];
    for (const entry of entries) {
      if (text === entry.text) continue;
      const error = validation(entry, text);
      if (error) throw new Error(`${entry.path}:${entry.line}: ${error}`);
      if (!files.has(entry.path)) files.set(entry.path, []);
      files.get(entry.path).push({ entry, text });
    }
  }
  return [...files].map(([path, entries]) => {
    const source = catalog.sourceByPath[path];
    return diffFile(path, source, replacements(source, entries));
  }).join('');
}
