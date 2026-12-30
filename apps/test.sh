#!/bin/sh
# The native app's tests, without a phone: storage and sync against a throwaway server with the
# made-up sources of the web app's tests (test/seed.mjs), and every screen, drawn to
# apps/shared/build/screens/. Needs Docker, Java 21 and the Android SDK (ANDROID_HOME).
set -eu
cd "$(dirname "$0")"
node strings.mjs --check
name=offlinepress-apps-test-$$
trap 'docker rm -f -v "$name" >/dev/null 2>&1 || true' EXIT
trap 'exit 130' INT TERM
docker build -q -t offlinepress:test .. >/dev/null
docker run -d --name "$name" -p 127.0.0.1::8080 -v "$PWD/../test/seed.mjs:/seed.mjs:ro" -v "$PWD/seed.mjs:/seed-apps.mjs:ro" -e NO_EXTERNAL=1 -e FETCH_INTERVAL_MIN=0 -e SIGNIN_NO_CODE=1 \
  -e ADMIN_EMAILS=test@example.com -e ADMIN_TOKEN=test-token offlinepress:test sh -c 'node /seed.mjs && node /seed-apps.mjs && exec node server/index.js' >/dev/null
OP_TEST_SERVER="http://$(docker port "$name" 8080 | head -1)/"; export OP_TEST_SERVER
i=0
until curl -sf -o /dev/null "${OP_TEST_SERVER}api/sites"; do i=$((i + 1)); [ $i -lt 40 ] || { docker logs "$name" | tail; exit 1; }; sleep 0.5; done
./gradlew :shared:jvmTest --rerun "$@"
