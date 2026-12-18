# syntax=docker/dockerfile:1
#
# api image (task T1.3). Built from the **repository root** so the pnpm workspace resolves:
#
#   docker build -f apps/api/Dockerfile -t anideck-api:local .
#
# The context matters: the api imports the workspace packages
# (`@ravileal/anideck-{domain,indexers,event-hub}`), so the build needs pnpm-workspace.yaml,
# the lockfile and those package sources, and the same context produces the web bundle.
#
# Single ingress: the api is the only HTTP server. The Vite build of apps/web is baked into this
# image at /web and served by the api (WEB_DIST=/web) with an SPA fallback — no nginx, no second
# node process. apps/web/Dockerfile exists to produce the bundle image on its own.
#
# This file is the ONLY api build recipe: `infra/sandbox/docker-compose.yml` and the media-stack
# `docker-compose.anime.yml` both point at it (`dockerfile: apps/api/Dockerfile`), so the image the
# E2E exercises and the image the prod stack runs come from the same instructions.
#
# Stages:
#   build   installs the workspace, compiles the three packages, then the api (repo root as
#           `rootDir`, the same override `api:typecheck` uses — the api's own `build` target in
#           apps/api/project.json carries it too), then the web bundle, then produces a pruned
#           production dependency tree with `pnpm deploy`
#   runtime the same node base with only the pruned deps, the api dist and the web bundle

FROM node:26-slim AS build

# HUSKY=0: the husky prepare script has no .git in the context and must not run in an image build.
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    HUSKY=0 \
    NX_NO_CLOUD=true \
    NX_DAEMON=false \
    CI=true

# better-sqlite3 ships prebuilt binaries for the common ABIs; the toolchain is the fallback when
# the base image's node ABI has no matching prebuild.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# node:26 no longer ships corepack, so pnpm is installed with npm (version pinned to packageManager)
RUN npm install --global pnpm@10.33.2 && pnpm --version

WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile

# The api imports the workspace packages, so `tsc -p tsconfig.json` alone rejects their sources
# with TS6059 (they sit outside apps/api/src). The packages are compiled first, and the api is
# compiled from the repo root with the same `--rootDir ../..` override the `build` target in
# apps/api/project.json and `api:typecheck` use. Output lands under `dist/apps/api/src`, which is
# the path the runtime CMD below mirrors.
RUN pnpm --filter @ravileal/anideck-domain exec tsc -p tsconfig.json
RUN pnpm --filter @ravileal/anideck-indexers exec tsc -p tsconfig.json
RUN pnpm --filter @ravileal/anideck-event-hub exec tsc -p tsconfig.json
RUN pnpm --filter @ravileal/anideck-api exec tsc -p tsconfig.json --rootDir ../..
RUN pnpm --filter @ravileal/anideck-web exec vite build

# Self-contained production tree: prod deps only, workspace links replaced by real directories.
# `--legacy` is required because the workspace does not set inject-workspace-packages.
RUN pnpm --filter @ravileal/anideck-api deploy --prod --legacy /deploy

FROM node:26-slim AS runtime

# No silent 0.0.0 default: the release pipeline passes APP_VERSION as a build arg and mirrors it in
# the OCI labels. When omitted (local dev build), the api resolves the version from
# apps/api/package.json instead; an invalid APP_VERSION fails the boot instead of reporting stale data.
ARG APP_VERSION
ARG APP_REVISION=
ARG APP_SOURCE=

LABEL org.opencontainers.image.title="anideck-api" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${APP_REVISION}" \
      org.opencontainers.image.source="${APP_SOURCE}"

ENV NODE_ENV=production \
    API_PORT=8481 \
    API_HOST=0.0.0.0 \
    DB_PATH=/data/anideck.db \
    WEB_DIST=/web \
    LIBRARY_PATH=/animes \
    DOWNLOADS_PATH=/downloads \
    APP_VERSION=${APP_VERSION}

WORKDIR /app

# Layout: node_modules at /app (node resolves upwards from /app/apps/api/dist), the api package.json
# at /app/apps/api so the dist stays an ES module ("type": "module") and `version` resolves.
COPY --from=build /deploy/node_modules ./node_modules
COPY --from=build /deploy/package.json ./apps/api/package.json
COPY --from=build /repo/apps/api/dist ./apps/api/dist
# absolute on purpose: WEB_DIST=/web, and a relative destination would land under /app/web
COPY --from=build /repo/apps/web/dist /web

# The SQLite file lives on a bind mount in compose; the mount point must be writable by `node`.
RUN mkdir -p /data && chown -R node:node /data

USER node
EXPOSE 8481

# No curl in the slim image: the container healthcheck (compose) uses node's fetch instead.
CMD ["node", "apps/api/dist/apps/api/src/main.js"]
