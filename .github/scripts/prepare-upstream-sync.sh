#!/usr/bin/env bash
set -euo pipefail

# The caller provides a clean checkout at the fork base and has fetched upstream.
upstream=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
base=$(git rev-parse --verify 'HEAD^{commit}')
bundle=${1:?bundle output path required}
export GIT_AUTHOR_NAME='github-actions[bot]' GIT_COMMITTER_NAME='github-actions[bot]'
export GIT_AUTHOR_EMAIL='41898282+github-actions[bot]@users.noreply.github.com'
export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
printf 'base=%s\nupstream=%s\n' "$base" "$upstream" >> "$GITHUB_OUTPUT"

if git merge-base --is-ancestor "$upstream" "$base"; then
  echo 'status=current' >> "$GITHUB_OUTPUT"
  echo 'Upweb already contains upstream main.' >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi

block() {
  printf 'status=blocked\nreason=%s\n' "$1" >> "$GITHUB_OUTPUT"
  printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
}

if ! common_base=$(git merge-base "$base" "$upstream"); then
  block 'The histories have no common ancestor.'
  exit 0
fi
printf 'Common ancestor: %s\n' "$common_base"

if ! git -c core.hooksPath=/dev/null merge --no-ff --no-commit "$upstream"; then
  if git rev-parse -q --verify MERGE_HEAD; then
    {
      printf '\nConflicting files (Git-quoted paths):\n\n'
      git diff --name-only --diff-filter=U | sed 's/^/    /'
      printf '\n'
    } >> "$GITHUB_STEP_SUMMARY"
    git merge --abort
    block 'Git reported a merge conflict.'
    exit 0
  fi
  echo 'Git could not prepare the merge.' >&2
  exit 1
fi

# Do not auto-land workflow or workflow-helper changes from upstream.
if ! git diff --cached --quiet -- .github/workflows .github/actions .github/scripts .github/dependabot.yml; then
  git merge --abort
  block 'The merge would change GitHub workflow or helper files.'
  exit 0
fi

# The commit is made without running anything from the candidate tree.
git -c core.hooksPath=/dev/null commit -m 'Merge upstream ArchiveWeb.page main' \
  -m 'Co-authored-by: Sakuya Izayoi <agent@stag.lol>'
git branch sync-candidate HEAD
git bundle create "$bundle" refs/heads/sync-candidate "^$base"
printf 'status=candidate\nsha=%s\n' "$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"
