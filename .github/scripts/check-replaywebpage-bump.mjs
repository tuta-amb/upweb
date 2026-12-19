import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const shaPattern = /^[0-9a-f]{40}$/;

export function checkManifests(before, after, expected) {
  const from = JSON.parse(before).dependencies?.replaywebpage;
  const to = JSON.parse(after).dependencies?.replaywebpage;
  if (typeof from !== 'string' || typeof to !== 'string' || to !== expected ||
      !stable.test(from) || !stable.test(to)) {
    throw new Error('Not an exact stable ReplayWeb.page pin matching the bot branch.');
  }
  const [major, minor, patch] = from.split('.').map(BigInt);
  const [nextMajor, nextMinor, nextPatch] = to.split('.').map(BigInt);
  if (major !== nextMajor || nextMinor < minor || (nextMinor === minor && nextPatch <= patch)) {
    throw new Error('Only stable ReplayWeb.page patch or minor upgrades are automatic.');
  }
  const pin = /("replaywebpage"\s*:\s*")(\d+\.\d+\.\d+)(")/g;
  let count = 0;
  const expectedManifest = before.replace(pin, (match, start, version, end) => {
    if (version !== from) return match;
    count++;
    return `${start}${to}${end}`;
  });
  if (count !== 1 || after !== expectedManifest) {
    throw new Error('package.json must change only the ReplayWeb.page pin.');
  }
  return to;
}

function main([base, candidate, expected]) {
  assert(shaPattern.test(base) && shaPattern.test(candidate), 'Expected exact git IDs.');
  const paths = git('diff', '--no-renames', '--name-status', '-z', base, candidate, '--').split('\0');
  assert.deepEqual(paths, ['M', 'package.json', 'M', 'yarn.lock', ''], 'Expected only two modified files.');
  for (const ref of [base, candidate]) {
    const entries = git('ls-tree', ref, '--', 'package.json', 'yarn.lock').trim().split('\n');
    assert(entries.length === 2 && entries.every((line) => line.startsWith('100644 blob ')),
      'Manifest and lock must be ordinary, non-executable files.');
  }
  const version = checkManifests(git('show', `${base}:package.json`),
    git('show', `${candidate}:package.json`), expected);
  process.stdout.write(`${version}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
