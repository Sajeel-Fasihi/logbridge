# Local dev image for the control-plane API. Build context: repo root.
FROM node:22-alpine
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @logbridge/api...
COPY packages/contracts packages/contracts
COPY apps/api apps/api
WORKDIR /app/apps/api
ENV NODE_ENV=development PORT=8787
EXPOSE 8787
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:8787/v1/health/live || exit 1
CMD ["node", "--import", "tsx", "src/server.ts"]
