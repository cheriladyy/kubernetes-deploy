FROM node:24-alpine

ENV NODE_ENV=production
WORKDIR /app

# Önce sadece bağımlılık dosyaları: kod değişince bu katman cache'ten gelir
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY app.js ./

# Image'daki hazır "node" kullanıcısı (uid 1000), root değil
USER node

EXPOSE 8080
CMD ["node", "app.js"]
