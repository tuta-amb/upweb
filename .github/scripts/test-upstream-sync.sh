#!/usr/bin/env bash
set -euo pipefail

script=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/prepare-upstream-sync.sh
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
export GITHUB_OUTPUT="$root/outputs" GITHUB_STEP_SUMMARY="$root/summary"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null

git init -q --initial-branch=main "$root/upstream"
cd "$root/upstream"
git config user.name Test
git config user.email test@example.test
printf 'original\n' > shared.txt
git add shared.txt
git commit -qm base
seed=$(git rev-parse HEAD)

git clone -q "$root/upstream" "$root/fork"
cd "$root/fork"
git config user.name Test
git config user.email test@example.test
printf 'fork edit\n' > shared.txt
git commit -qam 'fork change'
base=$(git rev-parse HEAD)

prepare() {
  : > "$GITHUB_OUTPUT"
  : > "$GITHUB_STEP_SUMMARY"
  git fetch -q "$root/upstream" refs/heads/main
  bash "$script" "$root/candidate.bundle"
}

prepare
grep -Fxq 'status=current' "$GITHUB_OUTPUT"
test ! -e "$root/candidate.bundle"

printf 'new code\n' > "$root/upstream/new.txt"
git -C "$root/upstream" add new.txt
git -C "$root/upstream" commit -qm 'non-overlapping upstream change'
upstream=$(git -C "$root/upstream" rev-parse HEAD)
prepare
grep -Fxq 'status=candidate' "$GITHUB_OUTPUT"
sha=$(git rev-parse HEAD)
grep -Fxq "sha=$sha" "$GITHUB_OUTPUT"
# Validate the artifact in a separate checkout at the original fork base, like CI.
git init -q --bare "$root/publish.git"
cd "$root/publish.git"
git fetch -q "$root/fork" "$base"
git fetch -q "$root/candidate.bundle" refs/heads/sync-candidate
test "$(git rev-parse FETCH_HEAD)" = "$sha"
test "$(git rev-parse "$sha^1")" = "$base"
test "$(git rev-parse "$sha^2")" = "$upstream"
test "$(git show "$sha:shared.txt")" = 'fork edit'
test "$(git show "$sha:new.txt")" = 'new code'
git update-ref refs/heads/main "$base"
git push -q "$root/publish.git" "$sha:refs/heads/main"
test "$(git rev-parse refs/heads/main)" = "$sha"
cd "$root/fork"
git reset -q --hard "$base"
git branch -D sync-candidate
rm "$root/candidate.bundle"

printf 'upstream edit\n' > "$root/upstream/shared.txt"
git -C "$root/upstream" commit -qam 'conflicting upstream change'
prepare
grep -Fxq 'status=blocked' "$GITHUB_OUTPUT"
grep -Fq 'shared.txt' "$GITHUB_STEP_SUMMARY"
test ! -e "$root/candidate.bundle"
test "$(git rev-parse HEAD)" = "$base"
test -z "$(git status --porcelain)"

git -C "$root/upstream" reset -q --hard "$seed"
mkdir -p "$root/upstream/.github/workflows"
printf 'name: workflow change\n' > "$root/upstream/.github/workflows/example.yml"
git -C "$root/upstream" add .github/workflows
git -C "$root/upstream" commit -qm 'change upstream workflows'
prepare
grep -Fxq 'status=blocked' "$GITHUB_OUTPUT"
grep -Fq 'workflow or helper files' "$GITHUB_STEP_SUMMARY"
test ! -e "$root/candidate.bundle"
test "$(git rev-parse HEAD)" = "$base"
test -z "$(git status --porcelain)"

printf '%s\n' 'Upstream sync checks passed: current, clean merge/bundle/push, conflict, workflow guard.'
