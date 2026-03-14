FROM node:20-alpine AS builder
WORKDIR /build
COPY src/task-worker/package.json src/task-worker/package-lock.json* ./
RUN npm ci --omit=dev 2>/dev/null || npm install --omit=dev

FROM node:20-alpine
# node:20-alpine already has user 'node' (uid 1000)

WORKDIR /app
COPY --from=builder /build/node_modules ./node_modules
COPY src/task-worker/package.json src/task-worker/server.js ./
USER node
EXPOSE 8081
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD wget -qO- http://localhost:8081/health || exit 1
CMD ["node", "server.js"]
