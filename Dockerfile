FROM node:20-alpine

WORKDIR /app
# VITE API URL - configured at build time
ARG VITE_SERVER_URL=https://unicorn-card-boadgame.onrender.com
ENV VITE_SERVER_URL=${VITE_SERVER_URL}

# Install server deps
COPY server/package*.json ./server/

RUN cd server && npm install uuid@9 && npm install --production

# Install and build client
COPY client/package*.json ./client/
RUN cd client && npm install

COPY client/ ./client/
RUN cd client && npm run build

# Copy server source
COPY server/ ./server/

# Card artwork: images in art/ named after cards are picked up automatically (see art/README.md).
# Mount a volume over /app/art to add images without rebuilding:  docker run -v "$PWD/art:/app/art" ...
COPY art/ ./art/



EXPOSE 3001
ENV PORT=3001
ENV NODE_ENV=production

CMD ["node", "server/index.js"]
