# syntax=docker/dockerfile:1
#
# web bundle image (task T1.3). Built from the repository root:
#
#   docker build -f apps/web/Dockerfile -t anime-tracker-web:local .
#
# This image holds nothing but the Vite output under /web. It exists so the plan's port table stays
# satisfiable and so the bundle can be extracted or hosted elsewhere if that is ever wanted:
#
#   docker create --name web-bundle anime-tracker-web:local
#   docker cp web-bundle:/web ./apps/web/dist
#   docker rm web-bundle
#
# In the sandbox and in docker-compose.yml the api serves the bundle itself (single ingress,
# WEB_DIST=/web), so this service is deliberately not part of the running stack.

FROM node:26-slim AS build

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    HUSKY=0 \
    NX_NO_CLOUD=true \
    NX_DAEMON=false \
    CI=true

# node:26 no longer ships corepack, so pnpm is installed with npm (version pinned to packageManager)
RUN npm install --global pnpm@10.33.2 && pnpm --version

WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @ravileal/anime-tracker-web exec vite build

FROM node:26-alpine AS web

WORKDIR /web
COPY --from=build /repo/apps/web/dist ./

# No server: the api is the ingress. The default command only proves the bundle is present, so
# `docker run --rm anime-tracker-web:local` is a usable sanity check and an accidental `up` of the
# service cannot shadow the api.
CMD ["sh", "-lc", "test -f /web/index.html && echo 'web bundle at /web (served by the api as WEB_DIST=/web)'"]
