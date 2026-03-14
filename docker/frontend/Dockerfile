FROM nginx:1.27-alpine

RUN rm /etc/nginx/conf.d/default.conf
COPY src/frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY src/frontend/index.html /usr/share/nginx/html/index.html
COPY src/frontend/css/ /usr/share/nginx/html/css/
COPY src/frontend/js/ /usr/share/nginx/html/js/

RUN chown -R nginx:nginx /usr/share/nginx/html /var/cache/nginx /var/log/nginx && \
    touch /var/run/nginx.pid && chown nginx:nginx /var/run/nginx.pid

EXPOSE 80
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD wget -qO- http://localhost/healthz || exit 1
CMD ["nginx", "-g", "daemon off;"]
