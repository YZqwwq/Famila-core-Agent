#!/bin/bash
set -euo pipefail
umask 077
(( EUID == 0 )) || { echo 'Run through the trusted supervisor' >&2; exit 1; }
action=${1:-}
task=${2:-}
[[ $task =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$ ]] || exit 2
shift 2
base=/srv/famila-codex-prod/work
vault=/var/lib/famila-supervisor-prod/snapshots
job="$base/$task"
mkdir -p "$base" "$vault/$task"
if [[ $action != snapshot ]]; then
  exec 8>"$vault/$task/execution.lock"
  flock -n 8 || { echo 'Task execution is active' >&2; exit 1; }
fi
exec 9>"$vault/$task/lock"
flock -n 9 || { echo 'Task workspace is busy' >&2; exit 1; }
case "$action" in
run|snapshot)
  [[ $action == snapshot || $# -gt 0 ]] || exit 2
  if [[ ! -d $job ]]; then install -d -m 700 -o famila-codex -g famila-codex "$job"; fi
  snap=$(date -u +%Y%m%dT%H%M%S%N)
  tmp=$(mktemp "$vault/$task/.partial.XXXXXX")
  trap 'rm -f -- "$tmp"' EXIT
  runuser -u famila-codex -- tar --one-file-system -C "$job" -cf - . > "$tmp"
  tar -tf "$tmp" >/dev/null
  mv "$tmp" "$vault/$task/$snap.tar"
  printf 'snapshot=%s\n' "$snap"
  if [[ $action == snapshot ]]; then exit 0; fi
  systemd-run --quiet --wait --collect --pipe --service-type=exec \
    -p User=famila-codex -p Group=famila-codex -p WorkingDirectory="$job" \
    -p NoNewPrivileges=yes -p PrivateTmp=yes -p ProtectSystem=strict -p ProtectHome=yes \
    -p InaccessiblePaths='/srv/famila/agent /etc/famila-mobile /var/lib/postgresql /var/lib/famila-migration /var/lib/famila-supervisor /var/lib/famila-supervisor-prod /srv/famila-codex-test' \
    -p ReadWritePaths="$job" -p UMask=0077 -p CPUQuota=100% -p MemoryMax=2G -p TasksMax=128 \
    -- "$@"
  ;;
restore)
  snap=${1:-}
  [[ $snap =~ ^[0-9]{8}T[0-9]{15}$ && -f $vault/$task/$snap.tar && -d $job ]] || exit 2
  recovered=$(mktemp -d "$base/.restore.XXXXXXXX")
  chown famila-codex:famila-codex "$recovered"
  runuser -u famila-codex -- tar --no-same-owner -xf - -C "$recovered" < "$vault/$task/$snap.tar"
  previous=$(mktemp -d "$vault/$task/before-restore.XXXXXXXX")
  mv -T "$job" "$previous/work"
  if ! mv -T "$recovered" "$job"; then mv -T "$previous/work" "$job"; exit 1; fi
  printf 'restored=%s\n' "$snap"
  ;;
*) exit 2 ;;
esac
