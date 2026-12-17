FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY services ./services
COPY shared ./shared
RUN addgroup -S -g 10001 app && adduser -S -u 10001 -G app app
USER app
EXPOSE 3000 3001 3003
CMD ["node", "services/api-gateway/src/index.js"]
