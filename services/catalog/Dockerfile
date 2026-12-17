FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY shared ./shared
COPY services/catalog ./services/catalog
EXPOSE 3001
CMD ["node", "services/catalog/src/index.js"]
