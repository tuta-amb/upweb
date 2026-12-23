import { buildPatch, validation } from './patch.mjs';

const $ = (id) => document.getElementById(id);
const datum = (id) => JSON.parse($(id).textContent);
const catalog = datum('catalog');
const references = datum('references');
const items = catalog.entries.map((e) => ({ ...e, key: e.id }));
const byKey = new Map(items.map((entry) => [entry.key, entry]));
const editor = $('editor'), rows = $('rows'), edit = $('edit');
const storageKey = 'upweb-copy:registry-drafts:v1';
let local = true, saved;
try { saved = JSON.parse(localStorage.getItem(storageKey)); }
catch { local = false; }
const drafts = Object.assign(Object.create(null), saved?.drafts);
const reviewed = new Set(saved?.reviewed ?? []);
let selected, filtered;

function persist() {
  if (local) {
    try { localStorage.setItem(storageKey, JSON.stringify({ drafts, reviewed: [...reviewed] })); }
    catch { local = false; }
  }
  $('store').textContent = local ? 'Drafts stay in this browser' : 'Drafts are not saved after reload';
}
function create(tag, text, klass) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (klass) el.className = klass;
  return el;
}
function renderScreens() {
  const before = $('screen').value;
  const names = [...new Set(items.filter((e) => !$('surface').value || e.locations.some((use) => use.surface === $('surface').value)).flatMap((e) => e.locations.length ? e.locations.filter((use) => !$('surface').value || use.surface === $('surface').value).map((use) => use.screen) : [e.screen]))];
  $('screen').replaceChildren(new Option('All screens', ''), ...names.map((name) => new Option(name, name)));
  if (names.includes(before)) $('screen').value = before;
}
function updateCount() {
  const total = Object.keys(drafts).filter((key) => byKey.has(key)).length;
  $('edit-count').textContent = total;
  $('export').disabled = !total;
}
function matches(e) {
  const surface = $('surface').value, screen = $('screen').value, filter = $('filter').value;
  if ((surface || screen) && !e.locations.some((use) => (!surface || use.surface === surface) && (!screen || use.screen === screen))) return false;
  if (filter === 'changed' && !Object.hasOwn(drafts, e.key)) return false;
  if (filter === 'reviewed' && !reviewed.has(e.key)) return false;
  if (filter === 'todo' && reviewed.has(e.key)) return false;
  const term = $('query').value.toLocaleLowerCase().trim();
  return !term || `${e.text} ${e.id} ${e.locations.map((u) => `${u.where} ${u.screen} ${u.surface} ${u.path}`).join(" ")} ${drafts[e.key] ?? ''}`.toLocaleLowerCase().includes(term);
}
function renderRows(preferred = selected?.key, focusRow = false) {
  filtered = items.filter(matches);
  $('result-count').textContent = `${filtered.length} / ${items.length} strings`;
  const current = filtered.find((e) => e.key === preferred) ?? filtered[0];
  const fragment = document.createDocumentFragment();
  let active;
  for (const e of filtered) {
    const button = create('button');
    button.type = 'button';
    button.dataset.key = e.key;
    button.append(create('span', e.text, 'row-title'), create('span', rowMeta(e), 'row-meta'));
    if (e.key === current?.key) { button.setAttribute('aria-current', 'true'); active = button; }
    fragment.append(button);
  }
  rows.replaceChildren(fragment);
  renderSelection(current);
  if (focusRow) active?.focus({ preventScroll: true });
}
const placements = {
  tokenControls: 'Are.na account menu', initRemember: 'Remembered sign-in', applyToken: 'Sign out',
  rejectToken: 'Expired sign-in', sizeFor: 'Download sizes', preparePDFs: 'Prepare downloads',
  setReplayMode: 'Open a different archive', loadProgress: 'Archive loading', load: 'Open archive',
  browseMyChannels: 'My channels', browseArchives: 'Search results', browse: 'Search / channels',
  pagination: 'Result pages', channelRow: 'Channel list item', card: 'Archive result card',
  openArchive: 'Open archive', originalPDF: 'Download original PDF', mountCrossOrigin: 'Replay frame',
  confirmUpload: 'Review and upload', finishUpload: 'Check upload and clean up',
  arenaSession: 'Upload sign-in', resetDestinationReview: 'Destination changed',
  requestBackup: 'Settings backup', pack: 'Pack PDF and WACZ', debuggerRun: 'Attach to capture tab',
  checkTab: 'Check capture tab', putAsset: 'Upload transfer', setupAreNaSignIn: 'Are.na sign-in',
};
const locationName = (e) => placements[e.where] ?? e.where;
function rowMeta(e) {
  return `${e.id}${Object.hasOwn(drafts, e.key) ? ' · Edited' : reviewed.has(e.key) ? ' · Reviewed' : ''}`;
}
function sourceUrl(e) {
  return `https://github.com/tuta-amb/upweb/blob/${catalog.revision}/${e.path}#L${e.line}`;
}
function sourceContext(entry) {
  const source = catalog.sourceByPath[entry.path];
  const begin = source.lastIndexOf('\n', Math.max(0, entry.start - 1)) + 1;
  const end = source.indexOf('\n', entry.end);
  const pre = create('pre');
  pre.append(source.slice(begin, entry.start), create('mark', source.slice(entry.start, entry.end)), source.slice(entry.end, end === -1 ? source.length : end));
  const link = create('a', `${entry.path}:${entry.line}`);
  link.href = sourceUrl(entry);
  link.target = '_blank';
  link.rel = 'noreferrer';
  return [link, pre];
}
function referenceFor(e) {
  if (e.surface === 'Viewer') {
    if (/download|sizeFor/i.test(e.where)) return references.download;
    if (/sign-in|^token|^applyToken|remember|^checkProfile|migration/i.test(e.where)) return references.signin;
    if (/channel view/i.test(e.where)) return references.channel;
    if (/Search|channel/i.test(`${e.where} ${e.screen}`)) return references.search;
    if (/Open archive|^load|^setReplayMode|^mount|^Replay/i.test(`${e.where}`)) return references.archive;
    return references.home;
  }
  if (e.screen === 'Toolbar popup') return references.popup;
  if (/confirmUpload|finishUpload|sign-in|transfer|^Save|suggestions/i.test(`${e.where} ${e.screen}`)) return references.upload;
  if (/^Capture controls|^Pack PDF|^Settings backup/.test(e.screen)) return references.capture;
  return undefined;
}
function renderSelection(entry) {
  selected = entry;
  editor.hidden = !entry;
  $('empty').hidden = Boolean(entry);
  if (!entry) return;
  const { key, text, slots } = entry;
  const activeUse = entry.locations.find((use) => (!$('surface').value || use.surface === $('surface').value) && (!$('screen').value || use.screen === $('screen').value)) ?? entry;
  const { screen, surface, where, kind } = activeUse;
  $('screen-name').replaceChildren(...key.split('.').flatMap((part, i) => i ? ['.', document.createElement('wbr'), part] : [part]));
  $('screen-name').title = locationName(activeUse);
  $('where').textContent = `${surface}${screen === where || surface === screen ? '' : ` / ${screen}`} · ${kind === 'textContent' ? 'text' : kind}${entry.locations.length > 1 ? ` · ${entry.locations.length} uses` : ''}`;
  $('source').href = sourceUrl(entry);
  $('original').textContent = text;
  edit.value = drafts[key] ?? text;
  $('fields').textContent = slots?.length ? `Keep ${slots.map((field) => '$' + field).join(', ')}. You can move them.` : '';
  $('occurrences').replaceChildren(...entry.locations.flatMap(sourceContext));
  const reference = referenceFor(activeUse);
  $('reference').hidden = !reference;
  $('reference').open = false;
  const image = $('reference-image');
  if (reference?.image) image.src = reference.image;
  else image.removeAttribute('src');
  image.hidden = !reference?.image;
  image.alt = reference?.caption ?? '';
  $('reference-caption').textContent = reference?.caption ?? '';
  $('live').hidden = !reference?.url;
  if (reference?.url) $('live').href = reference.url;
  editor.querySelector('details:last-child').open = false;
  refreshEdit();
}
function refreshEdit() {
  if (!selected) return;
  const invalid = validation(selected, edit.value);
  $('error').textContent = invalid;
  edit.setAttribute('aria-invalid', String(Boolean(invalid)));
  $('next').disabled = Boolean(invalid);
  $('reset').disabled = !Object.hasOwn(drafts, selected.key) && !reviewed.has(selected.key);
  $('state').textContent = reviewed.has(selected.key) ? 'Reviewed' : Object.hasOwn(drafts, selected.key) ? 'Draft' : 'Unchanged';
}
rows.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  rows.querySelector('[aria-current]')?.removeAttribute('aria-current');
  button.setAttribute('aria-current', 'true');
  renderSelection(byKey.get(button.dataset.key));
});
rows.addEventListener('keydown', (event) => {
  if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
  const button = event.target.closest('button');
  const sibling = event.key === 'ArrowDown' ? button?.nextElementSibling : button?.previousElementSibling;
  if (sibling) { event.preventDefault(); sibling.focus(); sibling.click(); }
});
edit.addEventListener('input', () => {
  if (edit.value === selected.text) delete drafts[selected.key];
  else drafts[selected.key] = edit.value;
  reviewed.delete(selected.key);
  persist();
  refreshEdit();
  updateCount();
  const row = rows.querySelector('[aria-current] .row-meta');
  if (row) row.textContent = rowMeta(selected);
});
$('reset').onclick = () => { edit.value = selected.text; edit.dispatchEvent(new Event('input')); edit.focus(); };
$('next').onclick = () => {
  const pos = filtered.findIndex((e) => e.key === selected.key);
  const next = filtered[pos + 1]?.key;
  reviewed.add(selected.key);
  persist();
  refreshEdit();
  renderRows(next ?? selected.key);
  if (next) edit.focus({ preventScroll: true });
};
$('query').oninput = () => renderRows();
$('surface').onchange = () => { renderScreens(); renderRows(); };
$('screen').onchange = $('filter').onchange = () => renderRows();
$('export').onclick = () => {
  const invalid = items.filter((e) => Object.hasOwn(drafts, e.key) && validation(e, drafts[e.key]));
  const summary = $('patch-status'), output = $('diff'), button = $('download');
  output.value = '';
  button.disabled = true;
  if (invalid.length) summary.textContent = `Fix named fields in ${invalid.length} draft${invalid.length === 1 ? '' : 's'} before exporting. First: ${invalid[0].id}`;
  else {
    try {
      output.value = buildPatch(catalog, drafts);
      summary.textContent = `Base revision: ${catalog.revision.slice(0, 12)}.`;
      button.disabled = !output.value;
    } catch (err) { summary.textContent = err.message; }
  }
  $('review').showModal();
};
$('download').onclick = () => {
  const url = URL.createObjectURL(new Blob([$('diff').value], { type: 'text/x-diff' }));
  const link = create('a');
  link.href = url;
  link.download = 'upweb-copy.patch';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
};
renderScreens();
persist();
updateCount();
renderRows();
