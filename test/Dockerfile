# The test image: Chromium, Firefox and the tests, apart from the app's own image (see scripts/test.sh).
FROM node:24-slim
WORKDIR /test
ENV PLAYWRIGHT_BROWSERS_PATH=/browsers HOME=/tmp
# playwright-core at the app's version (package-lock.json), and the browsers made for it.
COPY package-lock.json /tmp/lock.json
RUN v=$(node -p "require('/tmp/lock.json').packages['node_modules/playwright-core'].version") \
 && npm init -y >/dev/null && npm install --no-audit --no-fund "playwright-core@$v" \
 && npx playwright-core install --with-deps --only-shell chromium firefox \
 && rm -rf /var/lib/apt/lists/* /tmp/.npm /usr/share/doc
RUN mkdir /results && chown node:node /results
COPY test/lib.mjs test/line.mjs ./
COPY test/features ./features
USER node
CMD ["node", "--test", "--test-concurrency=1", "--test-reporter=spec", "features/*.test.mjs"]
