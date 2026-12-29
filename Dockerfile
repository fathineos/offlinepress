FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data YTDLP=/opt/yt-dlp/yt-dlp

# ffmpeg merges/fixes YouTube streams; yt-dlp is the standalone release binary,
# owned by the app user so it can self-update (YouTube changes often). chromium: the
# real browser for sites that agreed to one (BROWSER_HOSTS, see server/browser.js).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl chromium \
 && mkdir -p /opt/yt-dlp \
 && curl -fsSL -o /opt/yt-dlp/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux \
 && chmod 755 /opt/yt-dlp/yt-dlp && chown -R node:node /opt/yt-dlp \
 && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8080
USER node
CMD ["node", "server/index.js"]
