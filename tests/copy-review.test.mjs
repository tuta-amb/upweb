import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import copy from '../copy/render.cjs';
import { STRINGS, formatCopy } from '../copy/runtime.mjs';
import { collect, registryPath } from '../copy-review/catalog.mjs';
import { buildPatch } from '../copy-review/patch.mjs';

const catalog = collect(new URL('../', import.meta.url));
const entries = new Map(catalog.entries.map((entry) => [entry.id, entry]));

test('registry drives native HTML, extension manifest, and app code', () => {
  const intro = entries.get('viewer.home.intro');
  assert.equal(intro.text, STRINGS.viewer.home.intro);
  assert.equal(intro.locations[0].path, 'viewer/index.html');
  const confirm = entries.get('extension.capture.upload.confirmButton');
  assert.equal(confirm.text, 'Confirm upload');
  assert.equal(confirm.locations[0].path, 'src/upweb/control.ts');
  const opens = entries.get('viewer.archive.openButton');
  assert.deepEqual(new Set(opens.locations.map((where) => where.path)), new Set(['viewer/index.html', 'viewer/app.mjs']));
  assert.equal(copy.renderCopyHtml('<p>{{copy:viewer.home.heading}}</p>'), `<p>${STRINGS.viewer.home.heading}</p>`);
  assert.equal(copy.renderCopyJson('name', '{{copy:shared.brand.name}}'), 'rwp-na');
  assert.throws(() => copy.renderCopyHtml('{{copy:missing.copy}}'), /Unknown UI copy key/);
  assert.throws(() => copy.renderCopyHtml('{{copy:viewer-home}}'), /Malformed UI copy marker/);
  assert.ok(catalog.entries.every((entry) => entry.locations.length), 'every registry key is used');
  assert.ok(catalog.entries.every((entry) => entry.locations.every(({ path }) => !path.startsWith('src/ui/') || path === 'src/ui/app.ts')));
  assert.equal(entries.get('extension.archiveManager.about.forkSourceLink').text, STRINGS.extension.archiveManager.about.forkSourceLink);
});

test('named fields support reordering and treat interpolated values as text', () => {
  assert.equal(formatCopy('$amount $unit for $file ($$)', { unit: 'MB', amount: 2, file: '$unit' }), '2 MB for $unit ($)');
  assert.equal(formatCopy(STRINGS.viewer.archive.download.progressBytes, { received: '24', total: '120' }), '24 / 120 bytes');
  assert.equal(formatCopy(STRINGS.extension.capture.upload.destinationLabel, { channel: 'My channel', visibility: 'private' }), 'My channel (private)');
  const used = new Set();
  for (const [path, source] of Object.entries(catalog.sourceByPath)) {
    if (!/\.(mjs|ts)$/.test(path)) continue;
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    const check = (node) => {
      if (ts.isCallExpression(node) && node.expression.getText(file) === 'formatCopy') {
        const [copy, fields] = node.arguments;
        const key = copy.getText(file).replace(/^STRINGS\./, '');
        const entry = entries.get(key);
        assert.ok(entry, `${path}: unknown template ${key}`);
        assert.ok(ts.isObjectLiteralExpression(fields), `${path}: expected named fields for ${key}`);
        assert.deepEqual(fields.properties.map((property) => property.name.text).sort(), [...entry.slots].sort(), `${path}:${key}`);
        used.add(key);
      }
      ts.forEachChild(node, check);
    };
    check(file);
  }
  for (const entry of catalog.entries.filter(({ slots }) => slots.length)) assert.ok(used.has(entry.id), `missing formatCopy call for ${entry.id}`);
});

test('editor emits a registry-only Git patch and rejects missing fields', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'copy-review-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const first = 'viewer.home.intro';
  const second = 'extension.capture.upload.savedAndCleaned';
  const replacement = 'Done with $blockId.';
  const draft = { [first]: '</script><b>"Quoted"</b>', [second]: replacement };
  mkdirSync(join(cwd, 'copy'), { recursive: true });
  writeFileSync(join(cwd, registryPath), catalog.sourceByPath[registryPath]);
  const patch = buildPatch(catalog, draft);
  assert.deepEqual(patch.match(/^diff --git .+$/gm), ['diff --git a/copy/strings.json b/copy/strings.json']);
  execFileSync('git', ['apply', '--check'], { cwd, input: patch });
  execFileSync('git', ['apply'], { cwd, input: patch });
  const result = JSON.parse(readFileSync(join(cwd, registryPath), 'utf8'));
  assert.equal(result.viewer.home.intro, draft[first]);
  assert.equal(result.extension.capture.upload.savedAndCleaned, replacement);
  assert.throws(() => buildPatch(catalog, { [second]: 'Forgot a field' }), /Keep each field/);
  assert.equal(buildPatch(catalog, { [first]: entries.get(first).text }), '');
});
