FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY shared ./shared
COPY services/api-gateway ./services/api-gateway
EXPOSE 3000
CMD ["node", "services/api-gateway/src/index.js"]
