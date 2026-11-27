FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY server.js ./
ENV HUB_DATA_DIR=/data PORT=8787
# El proceso corre como `node` (sin privilegios): la carpeta de datos debe ser suya.
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
EXPOSE 8787
USER node
CMD ["node", "server.js"]
