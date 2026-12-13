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
    python3-dev \
    libffi8 \
    libffi-dev \
    build-essential \
    ca-certificates \
    curl \
  && python3 -m venv /opt/media-venv \
  && /opt/media-venv/bin/pip install --no-cache-dir --upgrade pip \
  && /opt/media-venv/bin/pip install --no-cache-dir --upgrade \
    "yt-dlp[default,curl-cffi]" \
    "bgutil-ytdlp-pot-provider==2.0.2" \
    gallery-dl \
  && ln -sf /opt/media-venv/bin/yt-dlp /usr/local/bin/yt-dlp \
  && ln -sf /opt/media-venv/bin/gallery-dl /usr/local/bin/gallery-dl \
  && /usr/local/bin/yt-dlp --list-impersonate-targets | grep -qi chrome \
  && /opt/media-venv/bin/python -c "import importlib.metadata as m; v = m.version('bgutil-ytdlp-pot-provider'); assert v == '2.0.2', v; import yt_dlp.plugins as p; p.load_all_plugins(); print('bgutil-ytdlp-pot-provider verified:', v)" \
  && /usr/local/bin/yt-dlp --verbose --version >/dev/null \
  && printf '%s\n' '--js-runtimes node' '--remote-components ejs:github' > /etc/yt-dlp.conf \
  && chmod 644 /etc/yt-dlp.conf \
  && apt-get purge -y --auto-remove build-essential python3-dev libffi-dev \
  && rm -rf /var/lib/apt/lists/*

RUN groupadd --system appuser \
  && useradd --system --gid appuser --create-home appuser \
  && mkdir -p /app/downloads /app/data /app/cookies /tmp/allardn-preview /tmp/allardn-cookies \
  && chmod 700 /tmp/allardn-cookies \
  && chown -R appuser:appuser /app /tmp/allardn-preview /tmp/allardn-cookies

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
    DATA_DIR=/app/data \
    COOKIES_DIR=/app/cookies \
    COOKIES_TEMP_DIR=/tmp/allardn-cookies \
    PREVIEW_TEMP_DIR=/tmp/allardn-preview

EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:4000/api/health || exit 1

CMD ["node", "apps/api/dist/server.js"]
