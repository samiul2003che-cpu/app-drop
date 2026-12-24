FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_ROOT=/data
ENV MAX_UPLOAD_MB=2048

VOLUME ["/data"]
EXPOSE 3000

CMD ["npm", "start"]
