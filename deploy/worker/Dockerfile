FROM scratch AS shared-source
WORKDIR /app
COPY src/platform/egress.js src/platform/fields.js src/platform/fleet.js src/platform/operator-file.js src/platform/pressure.js src/platform/private-egress.js src/platform/sqlite-files.js src/platform/worker.js ./src/platform/

FROM node:24-bookworm@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev && \
    node -e "if(process.version!=='v24.24.0'||require('playwright/package.json').version!=='1.65.1')process.exit(1)"

FROM dependencies AS browser
COPY scripts/prepare-isolated.mjs ./scripts/
COPY src/platform/engine.js ./src/platform/
RUN node scripts/prepare-isolated.mjs && chmod -R a+rX artifacts/isolated

FROM cgr.dev/chainguard/wolfi-base@sha256:08fde33c72c0d405d41a7176291e445d12572ce9adc8fe494aa0be6e92f826a5 AS common
ENV NODE_ENV=production HOME=/tmp/home
WORKDIR /app
RUN apk add --no-cache 'libstdc++=16.2.0-r5' && \
    mkdir -p /state /config /run/agentlane && chown 1000:1000 /state /run/agentlane && chmod 0700 /state /run/agentlane
COPY --from=dependencies /usr/local/bin/node /usr/local/bin/node
COPY --from=dependencies /usr/local/LICENSE /usr/local/LICENSE
COPY --from=dependencies /app/node_modules/ipaddr.js ./node_modules/ipaddr.js/
COPY LICENSE package.json ./

FROM common AS egress
COPY deploy/worker/egress.apk.lock ./deploy/worker/
RUN sed 's/=/-/' deploy/worker/egress.apk.lock | LC_ALL=C sort > /tmp/expected && \
    apk info -v | LC_ALL=C sort > /tmp/installed && \
    diff -u /tmp/expected /tmp/installed && rm /tmp/expected /tmp/installed
COPY --from=shared-source /app/src/platform/egress.js /app/src/platform/fields.js /app/src/platform/fleet.js /app/src/platform/operator-file.js /app/src/platform/pressure.js /app/src/platform/private-egress.js /app/src/platform/sqlite-files.js /app/src/platform/worker.js ./src/platform/
COPY scripts/egress.mjs ./scripts/
USER 1000:1000
CMD ["node", "scripts/egress.mjs", "/config/fleet.json"]

FROM common AS runtime
COPY deploy/worker/runtime.apk.lock ./deploy/worker/
RUN awk -v arch="$(apk --print-arch)" 'NF == 1 {print $1} NF == 2 && $1 == arch {print $2}' deploy/worker/runtime.apk.lock > /tmp/selection && \
    xargs apk add --no-cache < /tmp/selection && \
    sed 's/=/-/' /tmp/selection | LC_ALL=C sort > /tmp/expected && rm /tmp/selection && \
    apk info -v | LC_ALL=C sort > /tmp/installed && \
    diff -u /tmp/expected /tmp/installed && rm /tmp/expected /tmp/installed
COPY --from=shared-source /app/src/platform/egress.js /app/src/platform/fields.js /app/src/platform/fleet.js /app/src/platform/operator-file.js /app/src/platform/pressure.js /app/src/platform/private-egress.js /app/src/platform/sqlite-files.js /app/src/platform/worker.js ./src/platform/
COPY --from=browser /app/artifacts/isolated ./artifacts/isolated/
COPY --from=dependencies /app/node_modules/playwright ./node_modules/playwright/
COPY --from=dependencies /app/node_modules/playwright-core ./node_modules/playwright-core/
COPY deploy/worker/LICENSE.playwright deploy/worker/THIRD_PARTY.md ./deploy/worker/
COPY src/platform/engine.js src/platform/isolated.js src/platform/metrics.js src/platform/pool.js src/platform/roles.js ./src/platform/
COPY extension/semantic.js ./extension/
COPY scripts/fleet.mjs scripts/prepare-isolated.mjs ./scripts/
COPY deploy/worker/sandbox-smoke.mjs deploy/worker/collection-smoke.mjs ./deploy/worker/
USER 1000:1000
RUN node scripts/prepare-isolated.mjs --check
CMD ["node", "scripts/fleet.mjs", "work", "/config/fleet.json", "--private-egress"]
