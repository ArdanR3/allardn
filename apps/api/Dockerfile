# syntax=docker/dockerfile:1.7

FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

RUN npm ci

COPY packages/shared packages/shared
COPY apps/api apps/api

RUN npm run build:shared && npm run build:api && npm prune --omit=dev

FROM node:22-slim AS runner
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    python3-venv \
    ca-certificates \
    curl \
  && rm -rf /var/lib/apt/lists/* \
  && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
  && chmod a+rx /usr/local/bin/yt-dlp \
  && python3 -m venv /opt/gallery-dl-venv \
  && /opt/gallery-dl-venv/bin/pip install --no-cache-dir --upgrade gallery-dl \
  && ln -s /opt/gallery-dl-venv/bin/gallery-dl /usr/local/bin/gallery-dl \
  && printf '%s\n' '--js-runtimes node' '--remote-components ejs:github' > /etc/yt-dlp.conf \
  && chmod 644 /etc/yt-dlp.conf

RUN groupadd --system appuser \
  && useradd --system --gid appuser --create-home appuser \
  && mkdir -p /app/downloads /app/data \
  && chown -R appuser:appuser /app

COPY --from=builder --chown=appuser:appuser /app/package.json ./package.json
COPY --from=builder --chown=appuser:appuser /app/node_modules ./node_modules
COPY --from=builder --chown=appuser:appuser /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder --chown=appuser:appuser /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=appuser:appuser /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder --chown=appuser:appuser /app/apps/api/dist ./apps/api/dist

USER appuser

ENV NODE_ENV=production \
    API_HOST=0.0.0.0 \
    API_PORT=4000 \
    DOWNLOADS_DIR=/app/downloads \
    DATA_DIR=/app/data

EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:4000/api/health || exit 1

CMD ["node", "apps/api/dist/server.js"]
