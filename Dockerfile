# Production, minimal, non-root Node.js image (zero runtime npm dependencies)
FROM node:22-alpine

LABEL org.opencontainers.image.title="OpsHub" \
      org.opencontainers.image.description="Self-hosted Homelab Command Center & DevOps Toolkit" \
      org.opencontainers.image.version="1.0.0" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/app/data \
    APP_NAME=OpsHub \
    APP_ENV=production \
    APP_VERSION=1.0.0 \
    LOG_LEVEL=info

WORKDIR /app

COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public

# Create writable mount point for Docker volume / Kubernetes PVC
RUN mkdir -p /app/data && chown -R node:node /app/data

USER node

EXPOSE 8080

VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
