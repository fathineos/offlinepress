#!/bin/sh
# The app's tests, in Chromium and Firefox: the code as it is now, on throwaway servers
# (one per browser, side by side) with made-up sources (test/seed.mjs) and no way out to
# the internet, opened by the test image (test/Dockerfile). Nothing of the live or the staging
# server is used. Screenshots go to test-results/<browser>/.
#
#   npm test                          every feature, in both browsers
#   npm test -- search                only test/features/search.test.mjs (several names work too)
#   BROWSERS=firefox npm test         one browser
set -eu
cd "$(dirname "$0")/.."

BROWSERS=${BROWSERS:-chromium firefox}
APP=offlinepress-test-$$
files=
for name in "$@"; do
  [ -f "test/features/$name.test.mjs" ] || { echo "no test/features/$name.test.mjs"; exit 2; }
  files="$files features/$name.test.mjs"
done

docker build -q -t offlinepress:test . >/dev/null
docker build -q -t offlinepress-browsers -f test/Dockerfile . >/dev/null
rm -rf test-results && mkdir test-results
cleanup() {
  for b in $BROWSERS; do docker rm -f -v "$APP-$b" "$APP-$b-tests" >/dev/null 2>&1 || true; done
  docker network rm "$APP" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# A network with no way out. (With none at all, Chromium says it is offline.)
docker network create --internal "$APP" >/dev/null

# One browser's run, on a server of its own.
run() {
  app=$APP-$1
  docker run -d --name "$app" --network "$APP" -v "$PWD/test/seed.mjs:/seed.mjs:ro" \
    -e NO_EXTERNAL=1 -e FETCH_INTERVAL_MIN=0 -e SIGNIN_NO_CODE=1 -e ADMIN_EMAILS=test@example.com -e ADMIN_TOKEN=test-token \
    offlinepress:test sh -c 'node /seed.mjs && exec node server/index.js' >/dev/null
  i=0
  until docker exec "$app" node -e "fetch('http://localhost:8080/api/sites').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))" 2>/dev/null; do
    i=$((i + 1))
    [ $i -lt 40 ] || { echo "the test server didn't start:"; docker logs "$app" 2>&1 | tail -20; return 1; }
    sleep 0.5
  done
  # In the server's own network, so the app is at localhost: service workers need that, or https.
  # shellcheck disable=SC2086
  docker run --init --name "$app-tests" --network "container:$app" --shm-size 1g -e BROWSER="$1" offlinepress-browsers \
    ${files:+node --test --test-concurrency=1 --test-reporter=spec $files} && ok=0 || ok=1
  docker cp -q "$app-tests:/results/." test-results/ # copied, not a mounted folder: works whatever user Docker maps to
  return $ok
}

pids=
for b in $BROWSERS; do
  run "$b" > "test-results/$b.log" 2>&1 &
  pids="$pids $!"
done
failed=0
for p in $pids; do wait "$p" || failed=1; done
for b in $BROWSERS; do echo "== $b"; cat "test-results/$b.log"; done
exit $failed
