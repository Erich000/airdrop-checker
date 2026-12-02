FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY index.mjs eip7702.mjs ./
ENV NODE_ENV=production PORT=8787
EXPOSE 8787
CMD ["node", "index.mjs"]
