#!/bin/sh
# The server's own tests (test/server/): the code as it is now, in the app's image, with
# made-up sites on the same machine and no way out to the internet. No browser.
#
#   npm run test-server               every file of test/server/
#   npm run test-server -- robots     only test/server/robots.test.mjs (several names work too)
set -eu
cd "$(dirname "$0")/.."

files=
for name in "$@"; do
  [ -f "test/server/$name.test.mjs" ] || { echo "no test/server/$name.test.mjs"; exit 2; }
  files="$files test/server/$name.test.mjs"
done

docker build -q -t offlinepress:test . >/dev/null
# shellcheck disable=SC2086
docker run --rm --network none -v "$PWD/test/server:/app/test/server:ro" -v "$PWD/scripts:/app/scripts:ro" offlinepress:test \
  node --test --test-force-exit --test-reporter=spec ${files:-test/server/*.test.mjs}
