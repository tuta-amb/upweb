import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkManifests } from './check-replaywebpage-bump.mjs';

const manifest = (version, other = '9.0.0') => JSON.stringify({
  dependencies: { replaywebpage: version, other },
  scripts: { build: 'webpack' },
}, null, 2);

for (const to of ['2.5.8', '2.6.0', '2.12.0']) {
  test(`allows 2.5.6 → ${to}`, () => {
    assert.equal(checkManifests(manifest('2.5.6'), manifest(to), to), to);
  });
}
for (const to of ['2.5.5', '2.5.6', '2.4.99', '3.0.0', '2.6.0-beta.1', '2.6.0+test', '^2.6.0']) {
  test(`rejects 2.5.6 → ${to}`, () => {
    assert.throws(() => checkManifests(manifest('2.5.6'), manifest(to), to));
  });
}
test('rejects a version not named by the PR branch', () => {
  assert.throws(() => checkManifests(manifest('2.5.6'), manifest('2.6.0'), '2.5.8'));
});
test('rejects other manifest changes including added duplicate keys', () => {
  const before = manifest('2.5.6');
  assert.throws(() => checkManifests(before, manifest('2.5.8', '9.1.0'), '2.5.8'));
  const duplicate = manifest('2.5.8').replace('"replaywebpage": "2.5.8",',
    '"replaywebpage": "4.0.0", "replaywebpage": "2.5.8",');
  assert.throws(() => checkManifests(before, duplicate, '2.5.8'));
});
