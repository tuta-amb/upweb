export function validation(entry, replacement) {
  if (typeof replacement !== 'string') return 'Enter text.';
  if (replacement.length > 8000) return 'Use 8,000 characters or fewer.';
  if (replacement.includes('\0')) return 'Remove the null character.';
  const slots = [...replacement.matchAll(/\$\$|\$([a-zA-Z][a-zA-Z0-9_]*)/g)].flatMap((m) => m[1] ? [m[1]] : []).sort();
  const want = [...entry.slots].sort();
  if (slots.length !== want.length || slots.some((slot, i) => slot !== want[i])) {
    return want.length ? `Keep each field (${want.map((name) => '$' + name).join(', ')}).` : 'This string does not have any fields.';
  }
  return '';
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
  const path = 'copy/strings.json';
  const changes = catalog.entries.flatMap((entry) => {
    if (!Object.hasOwn(drafts, entry.id) || drafts[entry.id] === entry.text) return [];
    const text = drafts[entry.id];
    const error = validation(entry, text);
    if (error) throw new Error(`${entry.id}: ${error}`);
    return [{ start: entry.start, end: entry.end, value: JSON.stringify(text) }];
  });
  return changes.length ? diffFile(path, catalog.sourceByPath[path], changes) : '';
}
