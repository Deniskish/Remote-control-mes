#!/usr/bin/env bash
# The installed copy is independent of the checkout and never sources repo scripts.
set -Eeuo pipefail
umask 077
export GIT_TERMINAL_PROMPT=0
readonly repo=Deniskish/Remote-control-mes
readonly base=/opt/froncontrol
readonly state="$base/releases" conf="$base/deploy" snapshots="$base/backups"
readonly url="https://github.com/$repo.git"
readonly mode="${1:---check}"
fail() { echo "Auto-update: $*" >&2; exit 1; }
case "$mode" in
  --check|--apply|--rollback) ;;
  *) fail 'expected --check, --apply or --rollback' ;;
esac
cd "$state/src"
exec 8>"$state/auto-update.lock"
flock -n 8 || fail 'another deployment is active'
[[ ! -e "$state/paused" ]] || fail 'deployment paused, inspect the last run'
[[ -z "$(git status --porcelain)" ]] || fail 'checkout has local changes'
current=$(git rev-parse HEAD)
active=$(cat "$state/current-tag")
[[ "$active" =~ ^[a-z0-9][a-z0-9.-]+$ ]] || fail 'invalid current tag'
[[ "$active" == "mes-${current:0:12}" || "$active" == "$(cat "$state/original-tag")" ]] || fail 'checkout and deployed release differ'
compose() {
  docker compose -p froncontrol --env-file "$conf/.env" -f "$conf/compose.yaml" "$@"
}
check_health() {
  [[ "$(docker inspect -f '{{.State.Health.Status}}' froncontrol)" == healthy ]] &&
  [[ "$(curl -fsS --noproxy '*' --resolve "$domain:443:127.0.0.1" --max-time 10 "https://$domain/health.ashx")" == ok ]]
}
domain=$(sed -n 's/^MYCENTER_DOMAIN=//p' "$conf/.env")
[[ "$domain" =~ ^[a-zA-Z0-9.-]+$ ]] || fail 'invalid domain'
[[ "$(compose config --images)" == "mycenter:$active" ]] || fail 'unexpected Compose configuration'
[[ "$(docker inspect -f '{{.Image}}' froncontrol)" == "$(docker image inspect -f '{{.Id}}' "mycenter:$active")" ]] || fail 'running image differs from release'
if [[ "$mode" != --rollback ]]; then check_health || fail 'current release is unhealthy'; fi

if [[ "$mode" == --rollback ]]; then
  read -r tag target < "$state/previous"
  [[ "$tag" =~ ^[a-z0-9][a-z0-9.-]+$ && "$target" =~ ^[0-9a-f]{40}$ ]] || fail 'invalid rollback metadata'
  docker image inspect "mycenter:$tag" >/dev/null
  git cat-file -e "$target^{commit}"
else
  head_sha() { timeout 60 git ls-remote --exit-code "$url" refs/heads/main | cut -f1; }
  target=$(head_sha)
  [[ "$target" =~ ^[0-9a-f]{40}$ ]] || fail 'invalid main commit'
  tag="mes-${target:0:12}"
  if [[ "$target" == "$current" && "$active" == "$tag" ]]; then echo "Already at $tag"; exit 0; fi
  api="https://api.github.com/repos/$repo/actions/workflows/mycenter-ci.yml/runs"
  runs=$(curl -fsS --max-time 30 "$api?branch=main&event=push&head_sha=$target&per_page=1")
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
  timeout 300 git fetch --no-tags "$url" refs/heads/main
  [[ "$(git rev-parse FETCH_HEAD)" == "$target" ]] || fail 'main changed during fetch'
  git merge-base --is-ancestor "$current" "$target" || fail 'divergent history'
  git diff --quiet "$current" "$target" -- deploy/Dockerfile deploy/container-entrypoint.sh deploy/healthcheck.sh .github/workflows/mycenter-ci.yml .dockerignore || fail 'review build policy changes manually'
  echo "Eligible release: $active -> $tag"
  [[ "$mode" == --apply ]] || exit 0
  [[ $(df -Pm "$base" | awk 'END {print $4}') -gt 1400 ]] || fail 'insufficient free disk for build'
  # A separate worktree keeps the deployed checkout intact until health passes.
  if ! docker image inspect "mycenter:$tag" >/dev/null 2>&1; then
    git worktree add --quiet --detach "$state/build" "$target"
    trap 'git worktree remove "$state/build"' EXIT
    (cd "$state/build" && docker build -f deploy/Dockerfile --label "com.froncontrol.release=$target" -t "mycenter:$tag" .)
    git worktree remove "$state/build"
    trap - EXIT
  fi
  [[ "$(docker image inspect -f '{{index .Config.Labels "com.froncontrol.release"}}' "mycenter:$tag")" == "$target" ]] || fail 'wrong image revision'
  # Verify the packaged Windows clients against the exact files approved in Git.
  for file in agents/{MeshCmd,MeshCmd64,MeshService,MeshService64}.exe; do
    git show "$target:$file" | sha256sum | sed "s|  -$|  $file|"
  done | docker run --rm -i --network none --read-only --cap-drop ALL --security-opt=no-new-privileges --entrypoint sha256sum "mycenter:$tag" -c -
  [[ "$(head_sha)" == "$target" ]] || fail 'main moved during build'
fi

volumes=()
for name in meshcentral-data meshcentral-files meshcentral-web; do
  mount=$(docker volume inspect -f '{{.Mountpoint}}' "$name")
  [[ "$mount" == "/var/lib/docker/volumes/$name/_data" && -d "$mount" ]] || fail "unexpected volume $name"
  volumes+=("$name/_data")
done
needed=$(du -sm /var/lib/docker/volumes/meshcentral-{data,files,web}/_data | awk '{n+=$1} END {print n+512}')
[[ $(df -Pm "$base" | awk 'END {print $4}') -gt "$needed" ]] || fail 'insufficient space for snapshot'
snap=$(mktemp -d "$snapshots/mes-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
cp -a "$conf/.env" "$conf/config.json" "$conf/compose.yaml" "$snap/"
printf '%s %s\n' "$active" "$current" > "$snap/release"
sed "s/^MYCENTER_IMAGE_TAG=.*/MYCENTER_IMAGE_TAG=$tag/" "$snap/.env" > "$snap/next.env"
[[ "$(docker compose -p froncontrol --env-file "$snap/next.env" -f "$conf/compose.yaml" config --images)" == "mycenter:$tag" ]] || fail 'candidate tag mismatch'
install_env() {
  install -m 0600 "$1" "$conf/.env.next"
  mv -f "$conf/.env.next" "$conf/.env"
}
record_tag() {
  printf '%s\n' "$1" > "$state/current-tag.next"
  mv -f "$state/current-tag.next" "$state/current-tag"
}
recover() {
  trap - EXIT INT TERM
  echo "Deployment interrupted. Restoring $active, automatic updates paused." >&2
  install_env "$snap/.env"
  compose up --wait --wait-timeout 180 --no-build --pull never mycenter
  check_health || fail 'recovery health check failed'
  git checkout -q --detach "$current"
  record_tag "$active"
  echo "Restored $active. Snapshot: $snap" >&2
  exit 1
}
for f in .env compose.yaml config.json; do
  cmp -s "$snap/$f" "$conf/$f" || fail 'configuration changed'
done
printf '%s\n' "$snap" > "$state/paused"
trap recover EXIT
trap 'exit 1' INT TERM
compose stop -t 45 mycenter
[[ "$(docker inspect -f '{{.State.Running}}' froncontrol)" == false ]] || fail 'container did not stop'
tar -C /var/lib/docker/volumes -cf "$snap/volumes.tar" "${volumes[@]}"
tar -C /var/lib/docker/volumes -df "$snap/volumes.tar"
install_env "$snap/next.env"
compose up --wait --wait-timeout 180 --no-build --pull never mycenter
check_health || fail 'new release health check failed'
[[ "$(docker inspect -f '{{.Config.Image}}' froncontrol)" == "mycenter:$tag" ]] || fail 'wrong image running'
git checkout -q --detach "$target"
if [[ -f "$state/previous" ]]; then cp "$state/previous" "$snap/superseded"; fi
cp "$snap/release" "$state/previous.next"
mv -f "$state/previous.next" "$state/previous"
record_tag "$tag"
if [[ "$mode" == --apply ]]; then unlink "$state/paused"; fi
trap - EXIT INT TERM
echo "Deployed $tag. Previous image: $active. Snapshot: $snap"

# Only retire images built by this service, never the existing installation.
if [[ "$mode" == --apply && -s "$snap/superseded" ]]; then
  read -r obsolete revision < "$snap/superseded"
  if [[ "$obsolete" == "mes-${revision:0:12}" && "$obsolete" != "$active" && "$obsolete" != "$tag" ]] &&
     [[ "$(docker image inspect -f '{{index .Config.Labels "com.froncontrol.release"}}' "mycenter:$obsolete" 2>/dev/null)" == "$revision" ]]; then
    docker image rm "mycenter:$obsolete" || echo 'Could not retire the old image' >&2
  fi
fi
