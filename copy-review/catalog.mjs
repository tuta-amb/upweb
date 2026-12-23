import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

const groups = {
  Viewer: {
    'viewer/index.html': 'Viewer',
    'viewer/app.mjs': 'Viewer shell',
    'viewer/browse.mjs': 'Search and channels',
    'viewer/arena.mjs': 'Search / Are.na responses',
    'viewer/auth.mjs': 'Are.na sign-in',
    'viewer/archive.mjs': 'Open archive',
    'viewer/plain-pdf.mjs': 'Download plain PDF',
    'viewer/replay.mjs': 'Replay frame',
    'viewer/legacy-replay.mjs': 'Replay migration',
    'viewer/replay-bridge.html': 'Replay frame',
    'viewer/replay-bridge.mjs': 'Replay frame',
    'viewer/replay-player.html': 'Replay player',
    'viewer/replay-player.js': 'Replay player',
    'viewer/replay-not-found.html': 'Replay not found',
  },
  Extension: {
    'src/ext/manifest.json': 'Chrome toolbar and Extensions page',
    'static/upweb-launch.html': 'Toolbar popup',
    'src/upweb/launch.ts': 'Toolbar popup',
    'static/upweb-control.html': 'Capture controls',
    'src/upweb/control.ts': 'Capture controls',
    'src/upweb/channel-picker.ts': 'Channel suggestions',
    'src/upweb/arena.mjs': 'Are.na upload',
    'src/upweb/auth-worker.ts': 'Are.na sign-in',
    'src/upweb/backup-worker.ts': 'Settings backup',
    'src/upweb/upload-network.ts': 'Upload transfer',
    'src/upweb/upload-transport.ts': 'Upload transfer',
    'src/upweb/pdf.mjs': 'Pack PDF',
    'src/ext/bg.ts': 'Extension background',
    'src/ext/browser-recorder.ts': 'Recorder',
    'src/recorder.ts': 'Recorder',
    'static/popup.html': 'Classic popup',
    'src/popup.ts': 'Classic popup',
    'static/index.html': 'Classic archives',
    'src/ui/app.ts': 'Classic archives',
    'src/ui/coll-index.ts': 'Classic collection list',
    'src/ui/coll-info.ts': 'Classic collection details',
    'src/ui/coll.ts': 'Classic collection',
    'src/ui/upload.ts': 'Classic upload',
  },
};
function sourceGroups(root) {
  const out = structuredClone(groups);
  const roots = [
    ['Viewer', 'viewer', /\.(?:html|mjs|js)$/],
    ['Extension', 'src/upweb', /\.(?:html|mjs|ts)$/],
    ['Extension', 'src/ext', /\.(?:html|mjs|ts)$/],
    ['Extension', 'src/ui', /\.(?:html|mjs|ts)$/],
    ['Extension', 'static', /^upweb-.*\.html$/],
  ];
  for (const [surface, dir, match] of roots) {
    const scan = (folder) => {
      for (const entry of readdirSync(new URL(`${folder}/`, root), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const path = `${folder}/${entry.name}`;
        if (entry.isDirectory() && dir !== 'static') scan(path);
        else if (entry.isFile() && match.test(entry.name) && !/\.d\.[cm]?ts$|(?:^|\/)(?:build|replay-isolation|replay-retire)\.[cm]?js$/.test(path)) {
          out[surface][path] ??= entry.name;
        }
      }
    };
    scan(dir);
  }
  return out;
}
const labels = new Set(['alt', 'aria-label', 'aria-description', 'aria-valuetext', 'placeholder', 'title']);
const tags = /<!--[\s\S]*?-->|<![^>]*>|<\/?[a-z][\w:-]*(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
const attr = /(?:^|\s)([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gd;
const voids = new Set('area base br col embed hr img input link meta param source track wbr path'.split(' '));
const ignored = new Set(['style', 'script', 'svg']);
const normalized = (v) => v.replace(/\s+/g, ' ').trim();
const entities = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>', nbsp: '\u00a0', hellip: '…', mdash: '—', ndash: '–', times: '×', middot: '·', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©' };
const decode = (v) => v.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, key) => {
  if (!key.startsWith('#')) return Object.hasOwn(entities, key) ? entities[key] : match;
  const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
});
const hasCopy = (v) => /[\p{L}\p{N}]/u.test(v);
const region = {
  'viewer-header': 'Header', 'landing-nav': 'Home / header', 'archive-info': 'Open archive / header',
  'archive-actions': 'Open archive / header', 'archive-menu-panel': 'Open archive / navigation menu',
  'download-panel': 'Open archive / download menu', 'token-dialog': 'Are.na sign-in dialog',
  intro: 'Home', 'landing-open': 'Home / open archive', browse: 'Search / channels',
  'channel-field': 'Channel view', preview: 'Cover / print', confirm: 'Cover / print confirmation',
  record: 'Record the page', results: 'Save capture', publish: 'Save / upload to Are.na',
  uploadTransfer: 'Save / upload progress', backupEnable: 'Settings backup', backupRestore: 'Settings backup',
  backupForget: 'Settings backup',
};
function htmlEntries(html, offset, location, add, template = false, visibleInterpolation = () => {}) {
  const stack = [];
  const section = () => [...stack].reverse().find((tag) => tag.section)?.section || location;
  const hidden = () => stack.some((tag) => ignored.has(tag.name) || tag.decorative);
  const emit = (left, right, kind, where) => {
    // Dynamic parts of Lit templates are masked before scanning. Keep their
    // neighboring prose separately editable without touching the expression.
    const chunk = html.slice(left, right);
    for (const part of chunk.matchAll(/\0+/g)) visibleInterpolation(offset + left + part.index, offset + left + part.index + part[0].length);
    for (const part of chunk.matchAll(/[^\0]+/g)) {
      const trimmed = part[0].trim();
      if (!hasCopy(trimmed)) continue;
      const start = offset + left + part.index + part[0].indexOf(trimmed);
      add({ start, end: start + trimmed.length, text: normalized(decode(trimmed)), kind, where, template });
    }
  };
  let previous = 0;
  for (const match of html.matchAll(tags)) {
    const token = match[0];
    if (!hidden()) emit(previous, match.index, 'text', section());
    previous = match.index + token.length;
    const name = /^<\/?([\w:-]+)/.exec(token)?.[1].toLowerCase();
    if (!name) continue;
    if (token.startsWith('</')) {
      const i = stack.findLastIndex((node) => node.name === name);
      if (i !== -1) stack.length = i;
      continue;
    }
    const attrs = [...token.matchAll(attr)];
    const id = attrs.find((a) => a[1] === 'id')?.slice(2).find((v) => v != null);
    const sectionName = id === 'results' && location === 'Viewer' ? 'Search / channels' : region[id];
    const decorative = attrs.some((a) => a[1] === 'aria-hidden' && (a[2] ?? a[3]) === 'true');
    if (!hidden() && !ignored.has(name)) {
      for (const entry of attrs) {
        if (!labels.has(entry[1])) continue;
        const [start, end] = entry.indices[2] ?? entry.indices[3];
        emit(match.index + start, match.index + end, entry[1], sectionName || section());
      }
    }
    if (!voids.has(name) && !token.endsWith('/>')) stack.push({ name, section: sectionName, decorative });
  }
  if (!hidden()) emit(previous, html.length, 'text', section());
}

const nameOf = (node) => node?.name?.text;
const exprName = (node) => node && (node.name?.text ?? (ts.isIdentifier(node) ? node.text : ''));
const displayNames = /^(?:textContent|innerText|title|placeholder|alt|label|description|default_title|failureMsg|collTitle|statusText|errorMessage|SORTS|visibility|loadLabels|unavailable|notRecordingMessage|defaultFilename|rememberIssue|message|error)$/;
const apiActions = /^(apiError|expect|requireOK|checked|assertOK)$/;
const messageCalls = /^(?:Error|TypeError|status|tokenError|showSignIn|setError|alert|confirm|prompt|reject|Option|sendError|reportError)$/;
const literal = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n);
function funcName(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isGetAccessor(n)) return nameOf(n);
    if (ts.isVariableDeclaration(n) && (ts.isArrowFunction(n.initializer ?? n) || ts.isFunctionExpression(n.initializer ?? n))) return nameOf(n);
  }
}
function useKind(node, visibleSpans) {
  for (let n = node; n.parent; n = n.parent) {
    const p = n.parent;
    if (ts.isTemplateSpan(p) && visibleSpans.has(p)) return 'inline text';
    if (ts.isTaggedTemplateExpression(p)) return '';
    if (ts.isBinaryExpression(p)) {
      const op = p.operatorToken.kind;
      if (op === ts.SyntaxKind.EqualsToken && p.right === n) return displayNames.test(exprName(p.left)) ? exprName(p.left) : '';
      if (![ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.PlusToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(op)) return '';
    }
    if (ts.isVariableDeclaration(p) && p.initializer === n && displayNames.test(nameOf(p))) return nameOf(p);
    if (ts.isPropertyAssignment(p) && p.initializer === n && displayNames.test(nameOf(p))) return nameOf(p);
    if (ts.isConditionalExpression(p) && p.condition === n) return '';
    if (ts.isCallExpression(p) || ts.isNewExpression(p)) {
      const name = exprName(p.expression);
      const position = p.arguments?.indexOf(n) ?? -1;
      if (name === 'setAttribute' && position === 1 && labels.has(p.arguments[0]?.text)) return p.arguments[0].text;
      if (name === 'create' && position === 0 && ts.isPropertyAssignment(node.parent) && nameOf(node.parent) === 'title') return 'menu';
      if (messageCalls.test(name) && position === 0) return name;
      if (apiActions.test(name) && position === 1) return 'error fragment';
      return '';
    }
    if (ts.isSwitchStatement(p) || ts.isCaseClause(p) || ts.isIfStatement(p) || ts.isImportDeclaration(p)) return '';
    if (ts.isReturnStatement(p)) {
      return /(?:Message|Issue|Error|Label)$/.test(funcName(node)) ? 'message' : '';
    }
  }
  return '';
}

const coords = (source, index) => source.slice(0, index).split('\n').length;
function codeEntries(source, path, where, add) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const owned = /^viewer\/|^src\/upweb\//.test(path);
  const visibleSpans = new Set();
  function walk(node) {
    if (ts.isTaggedTemplateExpression(node) && exprName(node.tag) === 'html') {
      const start = node.template.getStart(file) + 1;
      const end = node.template.end - 1;
      const code = source.slice(start, end);
      const masked = code.split('');
      const spans = []; 
      if (ts.isTemplateExpression(node.template)) {
        let from = node.template.head.end - 2;
        for (const span of node.template.templateSpans) {
          const next = span.literal;
          const to = next.getStart(file) + 1;
          spans.push([from, span]);
          masked.fill('\0', from - start, to - start);
          from = next.end - 2;
        }
      }
      htmlEntries(masked.join(''), start, funcName(node) ?? where, add, true, (left, right) => {
        for (const [at, span] of spans) if (left <= at && at < right) visibleSpans.add(span);
      });
    }
    if (literal(node) && !ts.isTaggedTemplateExpression(node.parent)) {
      const start = node.getStart(file);
      const end = node.end;
      const kind = useKind(node, visibleSpans);
      const slots = ts.isTemplateExpression(node) ? node.templateSpans.map(({ expression, literal }) => ({ start: expression.getFullStart(), end: literal.getStart(file), suffix: literal.text })) : [];
      const text = ts.isTemplateExpression(node) ? node.head.text + slots.map((slot, i) => `⟪${i + 1}⟫${slot.suffix}`).join('') : node.text;
      const visible = text?.replace(/⟪\d+⟫/g, '').trim();
      const prose = /[\p{L}]{2,}[\s][\p{L}]{2,}/u.test(visible) && !/^(?:https?:|[.\/]|function\b|\d+:|use strict)/.test(visible);
      const config = path.endsWith('manifest.json') && node.parent.initializer === node && ['name', 'description', 'default_title'].includes(nameOf(node.parent));
      const explicit = (path === 'src/upweb/channel-picker.ts' && text === 'Yours') || (path === 'viewer/browse.mjs' && text === 'Are.na') || (path === 'src/ui/app.ts' && text === 'ArchiveWeb.page' && funcName(node) === 'constructor');
      const copyConst = ['SORTS','visibility','loadLabels','loadPhaseLabels','phases'].some((key) => {
        for (let n = node.parent; n && !ts.isBlock(n); n = n.parent) {
          if (ts.isVariableDeclaration(n) && nameOf(n) === key) return true;
        }
      });
      const tied = (path === 'viewer/arena.mjs' && text === 'search archives') || (path === 'src/upweb/control.ts' && text === 'visibility unknown');
      const hiddenCode = /^(?:@media |new Promise\(|noopener noreferrer$|allow-scripts |Bearer |[A-Z]+ \u27ea\d+\u27eb$)/.test(visible) || (path.endsWith('manifest.json') && !config);
      if (!hiddenCode && visible && hasCopy(visible) && (tied || config || explicit || copyConst || (kind && (prose || owned || labels.has(kind) || ['textContent','inline text'].includes(kind))) || (owned && prose)) &&
        !/^(?:content-type|[a-z]+\/[\w.+-]+|[#.][\w#.[\]="' -]+|\d+(?:px| MB)|[\w.-]+\.(?:html|js|wacz|pdf))$/i.test(visible)) {
        add({ start, end, text, slots, kind: kind || 'message', where: funcName(node) ?? where, quote: source[start], ...(tied ? { group: `${path}:${text}` } : {}) });
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(file);
}

export function collect(root) {
  const sourceByPath = {};
  const entries = [];
  const used = new Set();
  const occurrences = new Map();
  for (const [surface, paths] of Object.entries(sourceGroups(root))) {
    for (const [path, screen] of Object.entries(paths)) {
      const raw = readFileSync(new URL(path, root), 'utf8');
      sourceByPath[path] = raw;
      const add = (entry) => {
        const position = `${path}:${entry.start}`;
        if (used.has(position)) return;
        used.add(position);
        const anchor = JSON.stringify([path, entry.where, entry.kind, entry.text]);
        const occurrence = 1 + (occurrences.get(anchor) ?? 0);
        occurrences.set(anchor, occurrence);
        const id = createHash('sha256').update(`${anchor}:${occurrence}`).digest('hex').slice(0, 24);
        entries.push({ ...entry, id, path, surface, screen, line: coords(raw, entry.start) });
      };
      if (path.endsWith('.html')) htmlEntries(raw, 0, screen, add);
      else codeEntries(raw, path, screen, add);
    }
  }
  const positions = new Map(Object.keys(sourceByPath).map((path, i) => [path, i]));
  entries.sort((a, b) => positions.get(a.path) - positions.get(b.path) || a.start - b.start);
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const version = createHash('sha256').update(JSON.stringify(sourceByPath)).digest('hex').slice(0, 16);
  return { entries, revision, version, sourceByPath };
}
