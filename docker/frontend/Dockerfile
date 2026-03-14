# Stage 1: Build — collect and prepare static assets
FROM node:20-alpine AS builder

WORKDIR /build
COPY src/frontend/ .

# Stage 2: Runtime — serve via Nginx
FROM nginx:1.27-alpine

RUN rm /etc/nginx/conf.d/default.conf
COPY --from=builder /build/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /build/index.html /usr/share/nginx/html/index.html
COPY --from=builder /build/css/ /usr/share/nginx/html/css/
COPY --from=builder /build/js/ /usr/share/nginx/html/js/

RUN chown -R nginx:nginx /usr/share/nginx/html /var/cache/nginx /var/log/nginx && \
    touch /var/run/nginx.pid && chown nginx:nginx /var/run/nginx.pid

EXPOSE 80
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD wget -qO- http://localhost/healthz || exit 1
CMD ["nginx", "-g", "daemon off;"]
