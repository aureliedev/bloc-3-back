FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY shared ./shared
COPY services/price-event-worker ./services/price-event-worker
EXPOSE 3003
CMD ["node", "services/price-event-worker/src/index.js"]
