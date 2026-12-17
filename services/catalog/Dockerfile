FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY shared ./shared
COPY services/catalog ./services/catalog
RUN addgroup -S -g 10001 app && adduser -S -u 10001 -G app app
USER app
EXPOSE 3001
CMD ["node", "services/catalog/src/index.js"]
