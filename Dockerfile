# Stage 1: Install dependencies
FROM node:22-alpine AS deps
WORKDIR /app
COPY package*.json ./
COPY anylist-js/lib/ ./anylist-js/lib/
COPY scripts/prepare-client.mjs ./scripts/
RUN apk add --no-cache python3 make g++ && npm ci --omit=dev

# Stage 2: Runtime image
FROM node:22-alpine AS runtime
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY src/ ./src/
COPY scripts/ ./scripts/
COPY --from=deps /app/.anylist-client ./.anylist-client
COPY package.json ./

# Persistent data directory (SQLite DB) and config directory (allowed-emails.txt)
RUN mkdir -p /data /config && chown node:node /data
VOLUME /data
ENV DATA_DIR=/data
ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

# Run as the unprivileged user that ships with the node image
USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1

CMD ["node", "src/http/index.js"]
