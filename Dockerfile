FROM python:3.12-slim-bookworm AS txruntime
RUN pip install --disable-pip-version-check --no-cache-dir --only-binary=:all: yt-dlp==2026.12.12 pycryptodomex==3.23.0

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY scripts ./scripts
RUN npm run assets
COPY src ./src
COPY index.html vite.config.js ./
RUN npm run build && npm prune --omit=dev --no-fund --no-audit

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 VIDEO_ROOT=/media CACHE_ROOT=/cache TRANSCODED_ROOT=/hls
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /media /cache /hls /app/history && chown node:node /cache /app/history
COPY package.json LICENSE THIRD_PARTY.md ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=txruntime /usr/local/bin/python3.12 /usr/local/bin/python3.12
COPY --from=txruntime /usr/local/lib/libpython3.12.so.1.0 /usr/local/lib/
COPY --from=txruntime /usr/local/lib/python3.12 /usr/local/lib/python3.12
ENV TENCENT_PYTHON=/usr/local/bin/python3.12
RUN ldconfig && python3.12 -I -c "import yt_dlp, Cryptodome, ssl"
COPY server ./server
USER node
EXPOSE 8080
CMD ["node", "server/index.js"]
