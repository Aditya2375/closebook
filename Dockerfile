# A plain Node server, which is what this app is.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY src ./src
COPY public ./public
COPY data ./data
COPY scripts ./scripts
COPY server.js ./
ENV PORT=7860
EXPOSE 7860
CMD ["node", "server.js"]
