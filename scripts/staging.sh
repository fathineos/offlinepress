#!/bin/sh
# Staging server: the working copy's code on a second container, for trying
# changes by hand before a release. The live container and its data are only
# read (copies of its database and files). Staging itself never contacts another
# server (NO_EXTERNAL=1): no news or media fetches, no picture or episode
# downloads, no yt-dlp. It serves only what the copy gave it.
#
#   npm run staging                  build and (re)start staging with the code as it is now
#   npm run staging -- --fresh-data  also rebuild its data: a sample of the live data with one
#                                    source per kind (STAGING_SITES, below)
#   npm run staging -- --full-data   also rebuild its data: every source, without downloaded
#                                    episodes and videos (their files stay on the live server)
#   npm run staging -- --stop        stop and remove the staging container (its data stays)
#
# The sample keeps only STAGING_SITES (default: a news site, a podcast and a
# video channel): their articles, listed episodes and pictures, and the media
# files they have, copied from the live server. Staging then sees only those
# sources. Its stats start empty. Rebuild the data to bring newer articles over.
#
# Staging listens on 127.0.0.1:${STAGING_PORT:-8081} under /newsbeta (the app there keeps
# its storage apart from the live app's: see OP_NS in public/js/db.js). Next to the live
# app, with Tailscale (Funnel makes it public, like /news):
#   tailscale serve --bg --set-path=/newsbeta http://127.0.0.1:8081/newsbeta
set -eu
cd "$(dirname "$0")/.."

LIVE=offlinepress
NAME=offlinepress-staging
VOLUME=offlinepress-staging-data
IMAGE=offlinepress:staging
PORT=${STAGING_PORT:-8081}
BASE=/newsbeta
SITES=${STAGING_SITES:-mysite,mypodcast,mychannel}

mode=${1:-}
if [ "$mode" = "--stop" ]; then
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  echo "staging stopped (data kept in volume $VOLUME)"
  exit 0
fi

docker build -q -t "$IMAGE" . >/dev/null
# Each beta deploy gets a service worker of its own (its shell cache name with a build
# stamp), so phones that have beta open see "A new version is available" and reload into
# the new code, as after a release. The live image is left as it is.
BUILD=$(date -u +%Y%m%d%H%M%S)
printf 'FROM %s\nUSER root\nRUN sed -i "s/const SHELL_CACHE = '"'"'op-shell-v\\([^'"'"']*\\)'"'"'/const SHELL_CACHE = '"'"'op-shell-v\\1-beta.%s'"'"'/" /app/public/sw.js && grep -q "beta.%s" /app/public/sw.js\nUSER node\n' "$IMAGE" "$BUILD" "$BUILD" \
  | docker build -q -t "$IMAGE" - >/dev/null
docker rm -f "$NAME" >/dev/null 2>&1 || true
if ! docker volume inspect "$VOLUME" >/dev/null 2>&1; then
  docker volume create "$VOLUME" >/dev/null
  [ -n "$mode" ] || mode=--fresh-data
fi
in_volume() { docker run --rm -i -u 0 -v "$VOLUME:/data" --entrypoint sh "$IMAGE" -c "$1"; }

if [ "$mode" = "--fresh-data" ] || [ "$mode" = "--full-data" ]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  # A consistent copy of the live database, taken while it runs.
  docker exec "$LIVE" node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/offlinepress.db').exec(\"VACUUM INTO '/tmp/staging-copy.db'\")"
  docker cp -q "$LIVE:/tmp/staging-copy.db" "$tmp/offlinepress.db"
  docker exec "$LIVE" rm -f /tmp/staging-copy.db
  cp scripts/staging-sample.cjs "$tmp/"
  docker run --rm -u 0 -v "$VOLUME:/data" -v "$tmp:/in:ro" --entrypoint sh "$IMAGE" -c \
    'rm -rf /data/* /data/.sample && mkdir -p /data/images /data/media && cp /in/offlinepress.db /data/'
  if [ "$mode" = "--fresh-data" ]; then
    docker run --rm -u 0 -v "$VOLUME:/data" -v "$tmp:/in:ro" --entrypoint node "$IMAGE" \
      /in/staging-sample.cjs /data/offlinepress.db "$SITES" > "$tmp/files"
    # The kept sources' media files (each with its smaller versions) and pictures, from the live server.
    sed -n 's/^media \(.*\)\.[^.]*$/\1/p' "$tmp/files" > "$tmp/media-ids"
    sed -n 's/^image //p' "$tmp/files" > "$tmp/image-ids"
    docker exec "$LIVE" sh -c 'cd /data/media && ls' | grep -F -f "$tmp/media-ids" > "$tmp/media-files" || true
    docker exec "$LIVE" sh -c 'cd /data/images && ls' | grep -F -f "$tmp/image-ids" > "$tmp/image-files" || true
    [ -s "$tmp/media-files" ] && docker exec -i "$LIVE" tar -cf - -C /data/media -T - < "$tmp/media-files" | in_volume 'tar -xf - -C /data/media'
    [ -s "$tmp/image-files" ] && docker exec -i "$LIVE" tar -cf - -C /data/images -T - < "$tmp/image-files" | in_volume 'tar -xf - -C /data/images'
    echo "$SITES" | in_volume 'cat > /data/.sample'
    echo "copied $(wc -l < "$tmp/media-files") media files and $(wc -l < "$tmp/image-files") picture files"
  else
    in_volume 'node -e "const {DatabaseSync}=require(\"node:sqlite\");const d=new DatabaseSync(\"/data/offlinepress.db\");d.exec(\"DELETE FROM downloads; DELETE FROM devices; DROP TABLE IF EXISTS votes; DROP TABLE IF EXISTS logins; DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS users; DROP TABLE IF EXISTS user_sources; DROP TABLE IF EXISTS custom_sources; DROP TABLE IF EXISTS source_imports; DROP TABLE IF EXISTS source_requests\");console.log(\"dropped\", d.prepare(\"DELETE FROM articles WHERE media_url IS NOT NULL\").run().changes, \"stored episodes and videos\")"'
  fi
  in_volume 'chown -R node:node /data'
fi

# A sample keeps to its sources: the repo's source list, cut down to them (redone on each run,
# so changes to server/sites.json reach staging too).
extra=""
kept=$(in_volume 'cat /data/.sample 2>/dev/null || true')
if [ -n "$kept" ]; then
  node -e "
    const keep = process.argv[1].split(',');
    const all = JSON.parse(require('fs').readFileSync('server/sites.json', 'utf8'));
    process.stdout.write(JSON.stringify(all.filter((s) => keep.includes(s.id)), null, 2));
  " "$kept" | in_volume 'cat > /data/sites.json && chown node:node /data/sites.json'
  extra="-e SITES_FILE=/data/sites.json"
fi

# Fully offline: nothing goes out (add OWN_SOURCES_ONLINE=1 to let adding a source,
# and the work for sources people added, go online).
# shellcheck disable=SC2086
docker run -d --restart unless-stopped --name "$NAME" \
  -p "127.0.0.1:$PORT:8080" -v "$VOLUME:/data" --env-file .env \
  -e NO_EXTERNAL=1 -e SIGNIN_NO_CODE=1 -e EPISODES_PER_SHOW=1 -e BASE_PATH=$BASE $extra \
  "$IMAGE" >/dev/null

sleep 4
v=$(curl -s "http://127.0.0.1:$PORT$BASE/js/app.js" | grep -o "APP_VERSION = '[^']*'" || true)
echo "staging running on 127.0.0.1:$PORT$BASE — ${v:-not answering yet}${kept:+ — sources: $kept}"
