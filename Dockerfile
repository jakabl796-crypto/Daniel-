FROM node:24-slim

ENV DEBIAN_FRONTEND=noninteractive \
    DANIEL_DATA_DIR=/data \
    YTDLP_PATH=/opt/yt-dlp/bin/yt-dlp

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates \
       ffmpeg \
       fonts-dejavu-core \
       fonts-noto-core \
       imagemagick \
       librsvg2-bin \
       python3 \
       python3-venv \
    && python3 -m venv /opt/yt-dlp \
    && /opt/yt-dlp/bin/pip install --no-cache-dir --upgrade yt-dlp \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY . .
RUN mkdir -p /data && chown -R node:node /app /data
USER node

EXPOSE 3000
CMD ["npm", "start"]
