FROM node:24-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable \
  && corepack prepare pnpm@10.34.9 --activate

WORKDIR /app

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json tsconfig.json ./
COPY packages/config/package.json ./packages/config/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/db/package.json ./packages/db/
COPY packages/domain/package.json ./packages/domain/
COPY packages/engines/package.json ./packages/engines/
COPY packages/execution/package.json ./packages/execution/
COPY packages/observability/package.json ./packages/observability/
COPY packages/testing/package.json ./packages/testing/
COPY apps/api/package.json ./apps/api/
COPY apps/mcp/package.json ./apps/mcp/
COPY apps/scheduler/package.json ./apps/scheduler/
COPY apps/web/package.json ./apps/web/
COPY apps/worker/package.json ./apps/worker/

RUN pnpm install --frozen-lockfile --prod=false

COPY apps ./apps
COPY packages ./packages
COPY infra ./infra
COPY scripts ./scripts
COPY tooling ./tooling

RUN pnpm --filter @tradesoft/web build \
  && mkdir -p /data/imports \
  && chown -R node:node /app /data/imports

USER node

ENV NODE_ENV=production
ENV PORT=3000
ENV IMPORT_ROOT=/data/imports

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT:-3000}/readyz || exit 1

CMD ["node", "scripts/start-production.mjs"]
