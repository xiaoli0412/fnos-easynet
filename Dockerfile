# EasyNet runs mihomo and the Node.js dashboard side by side in one container.

FROM debian:bookworm-slim AS core-stage
ARG APT_MIRROR=http://deb.debian.org/debian
ARG MIHOMO_VERSION=v1.19.35
ARG MIHOMO_DOWNLOAD_BASE=https://github.com/MetaCubeX/mihomo/releases/download
ARG TARGETARCH=amd64
ARG TARGETVARIANT=
RUN sed -i "s|http://deb.debian.org/debian|${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl gzip \
    && rm -rf /var/lib/apt/lists/*
# Use the compatible build so the image also runs on x86-64 CPUs without v3.
RUN set -eu; \
    case "${TARGETARCH}${TARGETVARIANT}" in \
      amd64|amd64v*) MIHOMO_ARCH=amd64-compatible ;; \
      arm64|arm64v*) MIHOMO_ARCH=arm64 ;; \
      armv7) MIHOMO_ARCH=armv7 ;; \
      arm) MIHOMO_ARCH=armv7 ;; \
      *) echo "Unsupported Docker architecture: ${TARGETARCH}${TARGETVARIANT}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL --retry 3 --retry-delay 2 \
      "${MIHOMO_DOWNLOAD_BASE}/${MIHOMO_VERSION}/mihomo-linux-${MIHOMO_ARCH}-${MIHOMO_VERSION}.gz" \
      | gzip -dc > /usr/local/bin/mihomo; \
    chmod 0755 /usr/local/bin/mihomo; \
    /usr/local/bin/mihomo -v

FROM node:22-bookworm-slim
ARG APT_MIRROR=http://deb.debian.org/debian

LABEL org.opencontainers.image.title="EasyNet" \
      org.opencontainers.image.description="EasyNet — a lightweight mihomo operations console for fnOS with live traffic, policy control, and exit diagnostics." \
      org.opencontainers.image.version="2.1.0"

# iproute2 / iptables / nftables are used by mihomo only when TUN is enabled.
RUN sed -i "s|http://deb.debian.org/debian|${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates iproute2 iptables nftables tini \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app /config

COPY --from=core-stage /usr/local/bin/mihomo /usr/local/bin/mihomo

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY web ./web
COPY scripts/bootstrap-config.mjs scripts/wait-for-core.mjs ./scripts/
COPY scripts/docker-entrypoint.sh /usr/local/bin/easynet-entrypoint
# Normalize checkout line endings as a second guard against Windows archives.
RUN sed -i 's/\r$//' /usr/local/bin/easynet-entrypoint \
    && chmod 0755 /usr/local/bin/easynet-entrypoint /usr/local/bin/mihomo

# No dependencies to install: the server uses Node.js built-ins only.
# Credentials have no defaults and are intentionally not baked into the image.
ENV NODE_ENV=production \
    EASYNET_HOST=0.0.0.0 \
    EASYNET_PORT=8080 \
    EASYNET_CONFIG_PATH=/config/config.yaml \
    EASYNET_STATE_PATH=/config/easynet-state.json \
    MIHOMO_API_URL=http://127.0.0.1:9097 \
    MIHOMO_CONTROLLER_PORT=9097 \
    MIHOMO_MIXED_PORT=7890 \
    MIHOMO_DNS_PORT=1053 \
    TZ=Asia/Shanghai

VOLUME ["/config"]
EXPOSE 8080 7890

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.EASYNET_PORT || '8080'}/api/health`).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/easynet-entrypoint"]
