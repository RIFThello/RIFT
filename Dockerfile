FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    RIFT_ACCOUNT_FILE=/app/data/accounts.json

WORKDIR /app

# Dependencies are vendored in the repository, so no network install is needed
# at image build time. Only the tiny pure-JS `ws` package is required at runtime.
COPY package.json ./
COPY node_modules/ws ./node_modules/ws
COPY server ./server
COPY shared ./shared
COPY public ./public
COPY vendor ./vendor

EXPOSE 3000

# Accounts/friends are persisted in /app/data (mount a volume in production).
RUN mkdir -p /app/data && chown -R node:node /app/data
VOLUME ["/app/data"]

USER node

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1

CMD ["node", "server/index.js"]
