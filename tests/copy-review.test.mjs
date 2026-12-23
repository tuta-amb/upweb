import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { collect } from '../copy-review/catalog.mjs';
import { buildPatch, groupEntries } from '../copy-review/patch.mjs';

const catalog = collect(new URL('../', import.meta.url));
const entry = (path, text) => {
  const match = catalog.entries.find((e) => e.path === path && e.text === text);
  assert.ok(match, `${path}: ${text}`);
  return match;
};

test('copy catalog reaches both first-party and classic extension screens', () => {
  entry('viewer/index.html', 'Remember sign-in on this browser');
  entry('viewer/browse.mjs', 'Searching channel…');
  entry('viewer/arena.mjs', 'Newest first');
  entry('static/upweb-control.html', 'Review destination');
  entry('src/upweb/control.ts', 'Saved block ⟪1⟫. Local WACZ copy removed.');
  entry('src/popup.ts', 'Currently archiving');
  entry('src/ui/coll.ts', 'Exit Fullscreen');
  assert.deepEqual(catalog.entries.filter((e) => /^(?:noopener noreferrer|allow-scripts|new Promise|@media|default_title)/.test(e.text.trim())), []);
});

test('patch changes selected strings, escapes markup, and preserves runtime fields', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'copy-review-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const html = entry('viewer/index.html', 'Remember sign-in on this browser');
  const dynamic = entry('src/upweb/control.ts', 'Block ⟪1⟫ exists, but setting the replay link failed: ⟪2⟫. Retry the link without creating a new block.');
  const nested = entry('viewer/browse.mjs', 'channel');
  const outer = entry('viewer/browse.mjs', '⟪1⟫ ⟪2⟫ on this page.');
  const control = entry('src/upweb/control.ts', 'visibility unknown');
  const selected = new Map([[html, `</label><script>"' & \${x}</script>`], [dynamic, 'Block ⟪1⟫: ⟪2⟫. `Not ${newCode}`'], [nested, 'space'], [outer, 'Here: ⟪1⟫ ⟪2⟫'], [control, 'unknown audience']]);
  const draft = Object.fromEntries([...selected].map(([e, text]) => [e.group ?? e.id, text]));
  for (const path of new Set([...selected.keys()].map((e) => e.path))) {
    mkdirSync(join(cwd, dirname(path)), { recursive: true });
    writeFileSync(join(cwd, path), catalog.sourceByPath[path]);
  }
  const patch = buildPatch(catalog, draft);
  execFileSync('git', ['apply', '--check'], { cwd, input: patch });
  execFileSync('git', ['apply'], { cwd, input: patch });
  assert.match(readFileSync(join(cwd, html.path), 'utf8'), /&#60;\/label&#62;&#60;script&#62;/);
  assert.match(readFileSync(join(cwd, outer.path), 'utf8'), /Here: \$\{numbers.format\(channels.length\)\} \$\{channels.length === 1 \? "space" : "channels"\}/);
  const result = readFileSync(join(cwd, control.path), 'utf8');
  assert.equal(result.match(/"unknown audience"/g).length, groupEntries(catalog.entries).get(control.group).length);
  assert.match(result, /\\`Not \\\${newCode}\\`/);
  assert.equal(ts.createSourceFile(control.path, result, ts.ScriptTarget.Latest).parseDiagnostics.length, 0);
  assert.throws(() => buildPatch(catalog, { [dynamic.id]: 'Forgot a field ⟪1⟫' }), /Keep each field/);
  assert.equal(buildPatch(catalog, { [html.id]: html.text }), '');
});
