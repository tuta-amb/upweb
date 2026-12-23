import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { collect } from './catalog.mjs';

const here = (file) => new URL(file, import.meta.url);
const read = (file) => readFileSync(here(file), 'utf8');
const output = resolve(process.argv[2] ?? 'dist/upweb-copy-review.html');
const catalog = collect(here('../'));
const references = JSON.parse(read('references.json'));
for (const reference of Object.values(references)) {
  if (reference.file) reference.image = `data:image/webp;base64,${readFileSync(here(`screens/${reference.file}`)).toString('base64')}`;
  delete reference.file;
}
const json = (data) => JSON.stringify(data).replaceAll('<', '\\u003c');
const core = read('patch.mjs').replace(/^export /gm, '');
const app = read('app.mjs').replace(/^import .+\n/, '');
const contents = read('index.html').replace(/\/\* (CSS|CATALOG|REFERENCES|JS) \*\//g, (_, marker) => ({
  CSS: read('style.css'), CATALOG: json(catalog), REFERENCES: json(references), JS: `\n(() => {\n${core}\n${app}\n})();\n`,
})[marker]);
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, contents);
console.log(`${catalog.entries.length} string locations · ${catalog.revision.slice(0, 12)} · ${output}`);
