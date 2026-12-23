#!/usr/bin/env bash
# Install outside the checkout. Only a successful push to this repo's main is eligible.
set -Eeuo pipefail
export GIT_TERMINAL_PROMPT=0
readonly repo=Deniskish/Remote-control-mes
readonly base=/opt/mycenter
readonly tools="$base/deploy/current-tools"
readonly url="https://github.com/$repo.git"
fail() { echo "Auto-update: $*" >&2; exit 1; }
case "${1:---check}" in
  --check|--apply) ;;
  *) fail 'expected --check or --apply' ;;
esac
cd "$base/src"
exec 8>"$base/state/auto-update.lock"
flock -n 8 || exit 0
[[ ! -e "$base/state/maintenance-incomplete" ]] || fail 'maintenance incomplete'
[[ -z "$(git status --porcelain)" ]] || fail 'checkout has local changes'
current=$(git rev-parse HEAD)
active=$(cat "$base/state/current-image-tag")
[[ "$active" == "${current:0:12}" ]] || fail 'checkout and deployed release differ, reconcile manually'
target=$(git ls-remote --exit-code "$url" refs/heads/main | cut -f1)
[[ "$target" =~ ^[0-9a-f]{40}$ ]] || fail 'invalid main commit'
if [[ "$target" == "$current" ]]; then echo "Already at $active"; exit 0; fi

api="https://api.github.com/repos/$repo/actions/workflows/mycenter-ci.yml/runs"
runs=$(curl --fail --silent --show-error --max-time 25 \
  "$api?branch=main&event=push&head_sha=$target&per_page=1")
result=$(jq -er --arg sha "$target" '
  .workflow_runs[0] |
  if .head_sha == $sha and .head_branch == "main" and .event == "push"
     and .head_repository.id == 1418662027 and .repository.id == 1418662027
     and .status == "completed" then .conclusion else "waiting" end' <<<"$runs")
case "$result" in
  success) ;;
  waiting) echo "Waiting for CI on $target"; exit 0 ;;
  *) fail "CI result for $target: $result" ;;
esac
git fetch --no-tags "$url" refs/heads/main
[[ "$(git rev-parse FETCH_HEAD)" == "$target" ]] || fail 'main changed during fetch'
git merge-base --is-ancestor "$current" "$target" || fail 'divergent history'
# Changes to host tools or build policy need a separate operator review.
git diff --quiet "$current" "$target" -- deploy .github/workflows .dockerignore || fail 'review deployment changes manually'
[[ "$(git ls-tree "$target" deploy/deploy.sh)" == '100755 '* ]] || fail 'deploy.sh must be executable'
echo "Eligible release: $active -> ${target:0:12}"
[[ "${1:-}" == --apply ]] || exit 0
"$tools/backup.sh"
"$tools/restore.sh" --dry-run
[[ "$(git rev-parse HEAD)" == "$current" && -z "$(git status --porcelain)" ]] || fail 'checkout changed'
[[ "$(cat "$base/state/current-image-tag")" == "$active" ]] || fail 'release changed'
[[ "$(git ls-remote --exit-code "$url" refs/heads/main | cut -f1)" == "$target" ]] || fail 'main moved'
git checkout --detach "$target"
# A failed update or a manual rollback leaves HEAD ahead of the live tag.
# The mismatch above stops the timer from retrying a broken release.
"$tools/update.sh" update
[[ "$(cat "$base/state/current-image-tag")" == "${target:0:12}" ]] || fail 'unexpected live tag'
