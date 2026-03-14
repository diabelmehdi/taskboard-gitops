FROM node:20-alpine AS builder
WORKDIR /build
COPY src/notifier/package.json src/notifier/package-lock.json* ./
RUN npm ci --omit=dev 2>/dev/null || npm install --omit=dev

FROM node:20-alpine
RUN adduser -D -u 1000 appuser
WORKDIR /app
COPY --from=builder /build/node_modules ./node_modules
COPY src/notifier/package.json src/notifier/server.js ./
USER appuser
EXPOSE 8082
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD wget -qO- http://localhost:8082/health || exit 1
CMD ["node", "server.js"]
