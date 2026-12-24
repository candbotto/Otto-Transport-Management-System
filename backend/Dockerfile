# OTMS backend for Google Cloud Run (also runs anywhere Docker runs). No keys or secrets in the image:
# on Cloud Run the server runs as the otto-worker service account (GOOGLE_USE_RUNTIME_IDENTITY=1).
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY src ./src
USER node
# Cloud Run sets PORT (8080); the server reads it.
CMD ["node", "src/server.js"]
