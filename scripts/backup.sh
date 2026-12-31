#!/bin/bash
# OfflinePress's backup with restic (https://restic.net): the database, account key, icons,
# pictures and .env, encrypted. Videos and podcasts aren't in it: the server downloads the
# newest again. See "Backup" in README.md.
#
#   scripts/backup.sh run              back up now, and drop the old backups
#   scripts/backup.sh fetch <id>       bring a backup into the server's DATA_DIR/restore (for the admin area)
#   scripts/backup.sh drop <days>      delete the backups older than that, 7 days at least (for the admin area)
#   scripts/backup.sh <restic command> anything else goes to restic: init, snapshots, check, restore …
#
# Settings: ${OFFLINEPRESS_BACKUP:-~/.config/offlinepress-backup}/config, beside the files `password`
# and, for SFTP, `known_hosts`.
set -euo pipefail
umask 077
repo=$(cd "$(dirname "$0")/.." && pwd)
conf=${OFFLINEPRESS_BACKUP:-$HOME/.config/offlinepress-backup}
work=${OFFLINEPRESS_BACKUP_WORK:-$HOME/.cache/offlinepress-backup}

# How each run ended goes to $work/last, whatever stopped it (settings, Docker, the NAS): the backup
# helper tells the server, and the admin sees a warning. Lines: ok or failed, the time (ms), the error.
if [ "${1:-}" = run ]; then
  mkdir -p "$work"
  errors=$work/errors.$$ how=ok code=0
  "$0" run-now 2> "$errors" || { how=failed code=$?; }
  cat "$errors" >&2
  why=
  [ $how = ok ] || why=$(grep -m1 '^Fatal: ' "$errors" || grep -v '^[[:space:]]*$' "$errors" | tail -n1) || true
  printf '%s\n%s\n%s\n' "$how" "$(date +%s%3N)" "${why:-$([ $how = ok ] || echo "stopped with $code")}" > "$work/last.$$"
  mv "$work/last.$$" "$work/last"; rm -f "$errors"
  exit $code
fi

CONTAINER=offlinepress NAS_PORT=22 SSH_KEY= EXTRA=()
. "$conf/config"
export RESTIC_PASSWORD_FILE="$conf/password"
export RESTIC_REPOSITORY="${RESTIC_REPOSITORY:-sftp:$NAS_USER@$NAS_HOST:$NAS_PATH}"
opts=()
[[ $RESTIC_REPOSITORY != sftp:* ]] || opts=(-o "sftp.command=ssh -p $NAS_PORT -i $SSH_KEY -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=30 -o UserKnownHostsFile=$conf/known_hosts $NAS_USER@$NAS_HOST -s sftp")
r() { restic "${opts[@]}" "$@"; }
in_server() { docker exec "$CONTAINER" "$@"; }
sql_check="const {DatabaseSync}=require('node:sqlite');const c=new DatabaseSync(process.argv[1],{readOnly:true}).prepare('PRAGMA quick_check').get();if(Object.values(c)[0]!=='ok')throw new Error('the database copy is damaged')"
snap=$work/snapshot # always the same path, so versions compare
images=$(docker inspect "$CONTAINER" --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}')/images

save() { # [more tags]
  local copy=/tmp/offlinepress-backup.db code=0
  rm -rf "$snap"; mkdir -p "$snap"
  # A clean copy of the database, made while the server runs.
  in_server rm -f $copy
  in_server node --no-warnings -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/offlinepress.db',{readOnly:true}).exec(\"VACUUM INTO '$copy'\")"
  in_server node --no-warnings -e "$sql_check" $copy
  docker cp -q "$CONTAINER:$copy" "$snap/offlinepress.db"
  in_server rm -f $copy
  docker cp -q "$CONTAINER:/data/account-key" "$snap/account-key"
  docker cp -q "$CONTAINER:/data/logos" "$snap/logos" 2>/dev/null || true
  [ ! -e "$repo/.env" ] || cp "$repo/.env" "$snap/env"
  r backup --quiet --tag "offlinepress${1:+,$1}" "$snap" "$images" "${EXTRA[@]}" || code=$?
  rm -rf "$snap"
  # 3: a picture went while it was being read (the server tidies up): the rest is saved.
  [ $code = 0 ] || [ $code = 3 ] || return $code
}

fetch() { # id
  local id=$1
  got=$work/restore
  [[ $id =~ ^[a-f0-9]{8,64}$ ]] || { echo "not a backup's id" >&2; exit 2; }
  trap 'rm -rf "$got"' EXIT
  rm -rf "$got"; mkdir -p "$got/files" "$got/images"
  # Where its files were: another computer's folders, perhaps.
  local paths its_snap its_images
  paths=$(r snapshots "$id" --json | grep -o '"paths":\[[^]]*\]' | grep -o '"/[^"]*"' | tr -d '"')
  its_snap=$(grep '/offlinepress-backup/snapshot$' <<< "$paths"); its_images=$(grep '/images$' <<< "$paths")
  echo "step: saving"; save before-restore
  echo "step: fetching"; r restore "$id:$its_snap" --quiet --target "$got/files" >/dev/null
  rm -f "$got/files/env" # the settings stay as they are
  echo "step: pictures"
  # Only the pictures the server doesn't have any more.
  in_server ls /data/images | sort > "$got/here"
  r ls "$id" "$its_images" | sed -n "s#^$its_images/##p" | sort > "$got/then"
  comm -13 "$got/here" "$got/then" > "$got/missing"
  if [ -s "$got/missing" ]; then
    only=()
    if [ "$(wc -l < "$got/missing")" -le 500 ]; then sed 's#^#/#' "$got/missing" > "$got/only"; only=(--include-file "$got/only"); fi
    r restore "$id:$its_images" --quiet "${only[@]}" --target "$got/images" >/dev/null
    tar -C "$got/images" -cf - -T "$got/missing" | docker exec -i "$CONTAINER" tar -C /data/images --skip-old-files --no-same-owner -xf -
  fi
  echo "step: checking"
  in_server rm -rf /data/restore; in_server mkdir /data/restore
  tar -C "$got/files" -cf - . | docker exec -i "$CONTAINER" tar -C /data/restore --no-same-owner --no-overwrite-dir -xf -
  in_server node --no-warnings -e "$sql_check" /data/restore/offlinepress.db
}

drop() { # days
  [[ ${1:-} =~ ^[0-9]{1,4}$ ]] && [ "$((10#$1))" -ge 7 ] || { echo "7 days at least" >&2; exit 2; }
  # Counted back from the newest backup, which always stays.
  r forget --quiet --tag offlinepress --group-by '' --keep-last 1 --keep-within "$((10#$1))d" --prune
}

mkdir -p "$work"
case "${1:-}" in
  run-now|fetch|drop) exec 9> "$work/lock"; flock -w 3600 9 || { echo 'another backup or restore is still going' >&2; exit 1; } ;; # one at a time: the nightly one, or the admin's
esac
case "${1:-}" in
  run-now) # by `run`, above
    save
    # Everything of the last 3 days, then one a day, a week and a month.
    r forget --quiet --tag offlinepress --group-by '' --keep-within 3d --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune
    [ "$(date +%u)" != 7 ] || r check --quiet --read-data-subset=5% # Sundays: read some of it back
    r snapshots --latest 1 --compact ;;
  fetch) fetch "${2:-}" ;;
  drop) drop "${2:-}" ;;
  '') sed -n '2,13p' "$0"; exit 2 ;;
  *) r "$@" ;;
esac
