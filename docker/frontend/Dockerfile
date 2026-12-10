# syntax=docker/dockerfile:1

# Debian-based Node image is required because pnpm-workspace.yaml targets
# linux-x64-gnu native binaries (esbuild, lightningcss, rollup, tailwindcss oxide).
FROM node:24-bookworm-slim AS builder

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable && corepack prepare pnpm@10.26.1 --activate

WORKDIR /workspace

# Copy workspace manifests first for Docker layer caching
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY artifacts/digiq-admin/package.json ./artifacts/digiq-admin/package.json
COPY lib/api-client-react/package.json ./lib/api-client-react/package.json

RUN pnpm install --filter @workspace/digiq-admin... --frozen-lockfile

# Copy frontend and shared API client sources
COPY lib/api-client-react ./lib/api-client-react
COPY artifacts/digiq-admin ./artifacts/digiq-admin

ARG BASE_PATH=/
ARG VITE_SITE_URL=

ENV NODE_ENV=production \
    PORT=3000 \
    BASE_PATH=${BASE_PATH} \
    VITE_SITE_URL=${VITE_SITE_URL}

RUN pnpm --filter @workspace/digiq-admin run build


FROM nginx:1.27-alpine AS runtime

RUN rm -f /etc/nginx/conf.d/default.conf

COPY docker/frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /workspace/artifacts/digiq-admin/dist/public /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1/nginx-health >/dev/null 2>&1 || exit 1
