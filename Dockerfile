FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY services ./services
COPY shared ./shared
EXPOSE 3000 3001 3003
CMD ["node", "services/api-gateway/src/index.js"]
