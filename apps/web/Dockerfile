# Local dev image for the Data Integration UI (stand-in for S3 + CloudFront). Build context: repo root.
FROM node:22-alpine
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @logbridge/web...
COPY packages/contracts packages/contracts
COPY apps/web apps/web
WORKDIR /app/apps/web
ENV API_URL=http://api:8787
EXPOSE 5173
HEALTHCHECK --interval=10s --timeout=3s --retries=10 CMD wget -qO- http://127.0.0.1:5173/ >/dev/null || exit 1
CMD ["pnpm", "exec", "vite", "--host", "0.0.0.0"]
