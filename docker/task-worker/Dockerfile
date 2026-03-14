FROM node:20-alpine AS builder
WORKDIR /build
COPY src/task-worker/package.json src/task-worker/package-lock.json* ./
RUN npm ci --omit=dev 2>/dev/null || npm install --omit=dev

FROM node:20-alpine
RUN adduser -D -u 1000 appuser
WORKDIR /app
COPY --from=builder /build/node_modules ./node_modules
COPY src/task-worker/package.json src/task-worker/server.js ./
USER appuser
EXPOSE 8081
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD wget -qO- http://localhost:8081/health || exit 1
CMD ["node", "server.js"]
