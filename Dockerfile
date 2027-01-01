FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && rm -rf .next/standalone/.next/cache
# The build's trace misses what only the scripts use: the migrator, pg (it is traced already) and what
# `better-auth/crypto` needs for `torca-webos reset-password`. Copy exactly those.
RUN mkdir -p /extra/node_modules/@better-auth /extra/node_modules/@noble \
 && cp -r node_modules/drizzle-orm node_modules/pg node_modules/better-auth node_modules/jose /extra/node_modules/ \
 && cp -r node_modules/@better-auth/utils /extra/node_modules/@better-auth/ \
 && cp -r node_modules/@noble/hashes node_modules/@noble/ciphers /extra/node_modules/@noble/

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOST=0.0.0.0 PORT=3310 TORCA_WEB_DATA=/data
# pg_dump, pg_restore and psql, for `torca-webos backup` and `restore` and the backup before a migration
RUN apk add --no-cache postgresql19-client && mkdir /data && chown node:node /data
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --chown=node:node LICENSE NOTICE ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /extra/node_modules ./node_modules
COPY --from=build --chown=node:node /app/db ./db
COPY --from=build --chown=node:node /app/scripts ./scripts
COPY --from=build --chown=node:node /app/src/auth/address.ts /app/src/auth/setup-code.ts ./src/auth/
COPY --from=build --chown=node:node /app/src/db/url.ts ./src/db/
RUN printf '#!/bin/sh\ncd /app && exec node scripts/torca-webos.ts "$@"\n' > /usr/local/bin/torca-webos && chmod 755 /usr/local/bin/torca-webos
USER node
VOLUME /data
EXPOSE 3310
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD wget -qO /dev/null http://127.0.0.1:3310/healthz || exit 1
CMD ["node", "scripts/start.ts"]
