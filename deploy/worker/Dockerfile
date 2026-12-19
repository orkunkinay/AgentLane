FROM node:24-bookworm@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f AS dependencies
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/opt/browsers HOME=/tmp/home
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev && \
    node -e "if(require('playwright/package.json').version!=='1.65.1')process.exit(1)" && \
    node node_modules/playwright/cli.js install --with-deps chromium && \
    rm -rf /var/lib/apt/lists/* /root/.npm && \
    chmod -R a+rX /opt/browsers
FROM dependencies AS runtime
COPY LICENSE ./LICENSE
COPY deploy/worker/LICENSE.playwright deploy/worker/THIRD_PARTY.md ./deploy/worker/
COPY src/ ./src/
COPY extension/ ./extension/
COPY scripts/fleet.mjs scripts/egress.mjs ./scripts/
COPY deploy/worker/sandbox-smoke.mjs deploy/worker/collection-smoke.mjs ./deploy/worker/
RUN mkdir -p /state /config /run/agentlane && chown node:node /state /run/agentlane && chmod 0700 /state /run/agentlane
USER node
CMD ["node", "scripts/fleet.mjs", "work", "/config/fleet.json", "--private-egress"]
