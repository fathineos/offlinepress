# The app's files, made smaller (scripts/minify.mjs). What that needs stays out of the image.
FROM node:24-slim AS public
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY scripts/minify.mjs ./scripts/
COPY public ./public
RUN node scripts/minify.mjs public

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data YTDLP=/opt/yt-dlp/yt-dlp CHROMIUM=/usr/bin/chromium-headless-shell

# ffmpeg merges/fixes YouTube streams; yt-dlp is the standalone release binary,
# owned by the app user so it can self-update (YouTube changes often). chromium-headless-shell:
# the real browser, without its window, for sites that agreed to one (BROWSER_HOSTS, see
# server/browser.js). Then out goes what they bring only for a screen: graphics drivers,
# icons, keyboards (about 200 MB; nothing here loads them).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl chromium-headless-shell \
 && mkdir -p /opt/yt-dlp \
 && case "$(dpkg --print-architecture)" in arm64) ytdlp=yt-dlp_linux_aarch64 ;; *) ytdlp=yt-dlp_linux ;; esac \
 && curl -fsSL -o /opt/yt-dlp/yt-dlp "https://github.com/yt-dlp/yt-dlp/releases/latest/download/$ytdlp" \
 && chmod 755 /opt/yt-dlp/yt-dlp && chown -R node:node /opt/yt-dlp \
 && apt-get purge -y curl && apt-get autoremove -y \
 && dpkg --purge --force-depends libgl1-mesa-dri libllvm15 libz3-4 adwaita-icon-theme hicolor-icon-theme xkb-data shared-mime-info \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc /usr/share/man /usr/share/icons /usr/lib/chromium/libVkLayer_khronos_validation.so

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && rm -rf /root/.npm
COPY server ./server
COPY --from=public /build/public ./public
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8080
USER node
CMD ["node", "server/index.js"]
