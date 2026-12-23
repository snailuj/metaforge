# Metaforge production image for Cloud Run: Caddy serves the SPA and proxies
# the API, as deploy/production/metaforge-prod.caddy does on claudius. It holds
# no secrets, so /forge/forest serves cached forests only.
# Build with deploy/cloudrun/build.sh, which supplies the "data" context.

FROM golang:1.27.3-bookworm AS api
WORKDIR /src/api
COPY api/go.mod api/go.sum ./
RUN go mod download
COPY api/ ./
# cgo: the SQLite driver is mattn/go-sqlite3.
RUN CGO_ENABLED=1 go build -trimpath -o /out/metaforge ./cmd/metaforge \
 && CGO_ENABLED=1 go build -trimpath -o /out/forestcache ./cmd/forestcache

FROM node:22-bookworm-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
COPY strings/ /src/strings/
RUN npm run build

# Refuse a cache with no forests: the image would answer 503 to every forest.
# Runs in the Go image so the build needs no package mirror.
FROM api AS inputs
COPY --from=data lexicon_v2.db forest_cache.db /out/
RUN /out/forestcache -db /out/forest_cache.db stats | tee /out/cache-stats.txt \
 && ! grep -q 'forest cache is empty' /out/cache-stats.txt

FROM debian:bookworm-slim
ARG GIT_COMMIT=unknown
LABEL org.opencontainers.image.revision=$GIT_COMMIT
COPY --from=caddy:2.10.2 /usr/bin/caddy /usr/local/bin/caddy
COPY --from=api /out/metaforge /app/metaforge
COPY --from=web /src/web/dist /app/web
COPY strings/ /app/strings/
COPY --from=inputs /out/lexicon_v2.db /out/forest_cache.db /out/cache-stats.txt /app/data/
COPY deploy/cloudrun/Caddyfile /app/Caddyfile
COPY deploy/cloudrun/entrypoint.sh /app/entrypoint.sh
RUN useradd --system --uid 10001 --no-create-home metaforge
USER 10001
# Cloud Run gives a writable in-memory /tmp; everything else is read-only.
ENV PORT=8080 XDG_DATA_HOME=/tmp/caddy XDG_CONFIG_HOME=/tmp/caddy \
    METAFORGE_FOREST_CACHE=/tmp/forest_cache.db METAFORGE_LLM_LOG=/tmp/llm_calls.db \
    METAFORGE_CORS_ORIGIN=https://metaforge.julianit.me
ENTRYPOINT ["/app/entrypoint.sh"]
