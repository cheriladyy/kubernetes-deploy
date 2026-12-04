# --- Stage 1: blog/posts/*.md dosyalarını HTML'e çevir ---
FROM node:24-alpine AS blog-builder

WORKDIR /build

COPY blog/package.json blog/package-lock.json ./
RUN npm ci

COPY blog/ ./
RUN node build.js

# --- Stage 2: siteyi nginx ile sun ---
FROM nginx:alpine

RUN sed -i 's|/run/nginx.pid|/tmp/nginx.pid|' /etc/nginx/nginx.conf
RUN apk add --no-cache apache2-utils

# Nginx'in yazması gereken dizinlerin sahipliğini ayarla
RUN chown -R nginx:nginx \
    /var/cache/nginx \
    /var/log/nginx \
    /etc/nginx/conf.d

WORKDIR /usr/share/nginx/html

COPY index.html style.css mediaqueries.css blog.css script.js theme.js ./
COPY assets ./assets
COPY --from=blog-builder /build/dist ./blog

COPY nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --chmod=755 nginx/40-basic-auth.sh /docker-entrypoint.d/40-basic-auth.sh

ENV APP_ENV=dev

EXPOSE 8080

# Container non-root kullanıcıyla çalışacak
USER nginx

CMD ["nginx", "-g", "daemon off;"]