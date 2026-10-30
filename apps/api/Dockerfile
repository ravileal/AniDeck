# syntax=docker/dockerfile:1
#
# api image (task T1.3). Built from the **repository root** so the pnpm workspace resolves:
#
#   docker build -f apps/api/Dockerfile -t anime-tracker-api:local .
#
# The context matters: apps/api imports nothing outside its own tree today, but the build needs
# pnpm-workspace.yaml and the lockfile, and the same context produces the web bundle.
#
# Single ingress: the api is the only HTTP server. The Vite build of apps/web is baked into this
# image at /web and served by the api (WEB_DIST=/web) with an SPA fallback — no nginx, no second
# node process. apps/web/Dockerfile exists to produce the bundle image on its own.
#
# Stages:
#   build   installs the workspace, compiles the api (tsc) and the web app (vite), then produces a
#           pruned production dependency tree with `pnpm deploy`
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

# `tsc -p tsconfig.json` is the api's own build target (apps/api/project.json).
RUN pnpm --filter @ravileal/anime-tracker-api exec tsc -p tsconfig.json
RUN pnpm --filter @ravileal/anime-tracker-web exec vite build

# Self-contained production tree: prod deps only, workspace links replaced by real directories.
# `--legacy` is required because the workspace does not set inject-workspace-packages.
RUN pnpm --filter @ravileal/anime-tracker-api deploy --prod --legacy /deploy

FROM node:26-slim AS runtime

ENV NODE_ENV=production \
    API_PORT=8481 \
    API_HOST=0.0.0.0 \
    DB_PATH=/data/anime-tracker.db \
    WEB_DIST=/web \
    LIBRARY_PATH=/animes \
    DOWNLOADS_PATH=/downloads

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
CMD ["node", "apps/api/dist/main.js"]
