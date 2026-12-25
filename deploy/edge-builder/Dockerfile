# syntax=docker/dockerfile:1.7
ARG NODE_IMAGE=node:24-alpine

FROM ${NODE_IMAGE} AS build
WORKDIR /build

# Bundle only the standalone tool. The repository Worker source (src/) is not
# copied into this build context or into the runtime image.
RUN npm install --no-save --no-package-lock esbuild@0.28.1 yaml@2.9.1
COPY tools/edge-builder/src ./tools/edge-builder/src
RUN ./node_modules/.bin/esbuild tools/edge-builder/src/cli.ts \
      --bundle --platform=node --format=esm --target=node24 \
      --banner:js="import { createRequire as __edgeCreateRequire } from 'node:module'; const require = __edgeCreateRequire(import.meta.url);" \
      --outfile=/build/edge-builder.mjs

FROM ${NODE_IMAGE} AS mihomo
ARG MIHOMO_VERSION=v1.19.35
ARG TARGETARCH
LABEL org.opencontainers.image.title="edge-builder-mihomo" \
      org.opencontainers.image.version="${MIHOMO_VERSION}"
RUN apk add --no-cache ca-certificates wget \
 && case "${TARGETARCH:-amd64}" in \
      amd64) asset="mihomo-linux-amd64-compatible-${MIHOMO_VERSION}.gz" ;; \
      arm64) asset="mihomo-linux-arm64-${MIHOMO_VERSION}.gz" ;; \
      *) echo "unsupported TARGETARCH=${TARGETARCH}" >&2; exit 1 ;; \
    esac \
 && wget -q -O /tmp/mihomo.gz \
      "https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/${asset}" \
 && gunzip -c /tmp/mihomo.gz > /usr/local/bin/mihomo \
 && chmod 0755 /usr/local/bin/mihomo \
 && rm /tmp/mihomo.gz \
 && /usr/local/bin/mihomo -v

FROM ${NODE_IMAGE} AS runtime
ARG MIHOMO_VERSION=v1.19.35

RUN apk add --no-cache ca-certificates tzdata tini
WORKDIR /app
COPY --from=build /build/edge-builder.mjs /app/edge-builder.mjs
COPY --from=mihomo /usr/local/bin/mihomo /usr/local/bin/mihomo

# Bind-mounted private/state directories are supplied by docker-compose. The
# numeric group 65534 is the iStoreOS direct-egress GID required by the CLI.
RUN mkdir -p /app/private /app/state \
 && chown -R 1000:65534 /app/private /app/state \
 && chmod 0755 /app/edge-builder.mjs /usr/local/bin/mihomo

ENV NODE_ENV=production \
    EDGE_PRIVATE_DIR=/app/private \
    EDGE_STATE_DIR=/app/state \
    MIHOMO_BIN=/usr/local/bin/mihomo

USER 1000:65534
ENTRYPOINT ["/sbin/tini", "--", "node", "/app/edge-builder.mjs"]
CMD ["--help"]
