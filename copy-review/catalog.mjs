import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

export const registryPath = 'copy/strings.json';
const references = /\bSTRINGS\.([a-zA-Z][a-zA-Z0-9]*(?:\.[a-zA-Z][a-zA-Z0-9]*)+)|\{\{copy:([a-zA-Z][a-zA-Z0-9]*(?:\.[a-zA-Z][a-zA-Z0-9]*)+)\}\}/g;
const areas = {
  'viewer/index.html': 'Viewer', 'viewer/app.mjs': 'Viewer shell',
  'viewer/browse.mjs': 'Search and channels', 'viewer/arena.mjs': 'Search / Are.na responses',
  'viewer/auth.mjs': 'Are.na sign-in', 'viewer/archive.mjs': 'Open archive',
  'viewer/plain-pdf.mjs': 'Download plain PDF', 'viewer/replay.mjs': 'Replay frame',
  'viewer/legacy-replay.mjs': 'Replay migration', 'viewer/replay-bridge.html': 'Replay frame',
  'viewer/replay-player.html': 'Replay player', 'viewer/replay-not-found.html': 'Replay not found',
  'src/ext/bg.ts': 'Capture worker', 'src/ext/manifest.json': 'Chrome toolbar and Extensions page',
  'static/upweb-launch.html': 'Toolbar popup', 'src/upweb/launch.ts': 'Toolbar popup',
  'static/upweb-control.html': 'Capture controls', 'src/upweb/control.ts': 'Capture controls',
  'src/upweb/channel-picker.ts': 'Channel suggestions', 'src/upweb/arena.mjs': 'Are.na upload',
  'src/upweb/auth-worker.ts': 'Are.na sign-in', 'src/upweb/backup-worker.ts': 'Settings backup',
  'src/upweb/upload-transport.ts': 'Upload transfer', 'src/upweb/pdf.mjs': 'Pack PDF',
  'static/popup.html': 'Classic popup title',
};
const lineAt = (source, offset) => source.slice(0, offset).split('\n').length;

function files(root) {
  function scan(folder) {
    return readdirSync(new URL(`${folder}/`, root), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((ent) => {
      const path = `${folder}/${ent.name}`;
      if (ent.isDirectory()) return folder === 'static' ? [] : scan(path);
      return /\.(?:(?:m|c)?js|ts|html|json)$/.test(path) ? [path] : [];
    });
  }
  return [...new Set([...Object.keys(areas), ...['viewer', 'src', 'static'].flatMap(scan)])];
}

export function collect(root) {
  const registry = readFileSync(new URL(registryPath, root), 'utf8');
  JSON.parse(registry);
  const parsed = ts.parseJsonText(registryPath, registry);
  const registryEntries = new Map();
  function walk(object, path = []) {
    if (!object || !ts.isObjectLiteralExpression(object)) throw new Error('Copy registry must be a JSON object.');
    for (const prop of object.properties) {
      if (!ts.isPropertyAssignment(prop) || !ts.isStringLiteral(prop.name) || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(prop.name.text)) throw new Error('Invalid copy path. Use dot-separated words.');
      const key = [...path, prop.name.text];
      if (ts.isObjectLiteralExpression(prop.initializer)) walk(prop.initializer, key);
      else if (ts.isStringLiteral(prop.initializer)) {
        const id = key.join('.');
        if (registryEntries.has(id)) throw new Error(`Duplicate UI copy key: ${id}`);
        registryEntries.set(id, prop.initializer);
      } else throw new Error(`Expected text at ${key.join('.')}`);
    }
  }
  walk(parsed.statements[0]?.expression);
  const labels = JSON.parse(readFileSync(new URL('./places.json', import.meta.url), 'utf8'));
  const uses = new Map();
  const sourceByPath = { [registryPath]: registry };
  for (const path of files(root)) {
    const source = readFileSync(new URL(path, root), 'utf8');
    for (const hit of source.matchAll(references)) {
      const key = hit[1] ?? hit[2];
      const line = lineAt(source, hit.index);
      if (!registryEntries.has(key)) throw new Error(`${path}:${line}: registry is missing ${key}`);
      const surface = path.startsWith('viewer/') ? 'Viewer' : 'Extension';
      const hints = (labels[key] ?? []).filter((place) => place[0] === path);
      const screen = hints[0]?.[1] ?? areas[path] ?? path;
      const found = uses.get(key) ?? [];
      const hint = hints[found.filter((use) => use.path === path).length] ?? hints[0];
      found.push({ path, line, surface, screen, where: hint?.[2] ?? screen, kind: hint?.[3] ?? 'text', start: hit.index, end: hit.index + hit[0].length });
      uses.set(key, found);
      sourceByPath[path] = source;
    }
  }
  const entries = [...registryEntries].map(([key, node]) => {
    const text = node.text;
    const start = node.getStart(parsed), end = node.end;
    const locations = uses.get(key) ?? [];
    const primary = locations[0];
    return { id: key, text, quote: '"', path: registryPath, start, end, line: lineAt(registry, start),
      surface: primary?.surface ?? '', screen: primary?.screen ?? 'Unreferenced', where: primary?.where ?? 'Unreferenced',
      kind: primary?.kind ?? 'text', locations, slots: [...text.matchAll(/\$\$|\$([a-zA-Z][a-zA-Z0-9_]*)/g)].flatMap((m) => m[1] ? [m[1]] : []) };
  });
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  return { entries, revision, sourceByPath };
}
