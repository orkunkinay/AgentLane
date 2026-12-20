FROM node:24-bookworm@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f AS dependencies
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/opt/browsers HOME=/tmp/home
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev && \
    node -e "if(require('playwright/package.json').version!=='1.65.1')process.exit(1)" && \
    node node_modules/playwright/cli.js install --with-deps chromium && \
    rm -rf /var/lib/apt/lists/* /root/.npm && \
    chmod -R a+rX /opt/browsers
RUN apt-get update && apt-get install -y --no-install-recommends xvfb openbox libx11-dev libxtst-dev gcc && rm -rf /var/lib/apt/lists/*
COPY src/ ./src/
COPY extension/ ./extension/
COPY experiments/takeover-scope.mjs experiments/report-output.mjs ./experiments/
COPY deploy/attention-test/ ./deploy/attention-test/
RUN cp deploy/attention-test/native-host.sh /usr/local/bin/attention-native-host && chmod 0755 /usr/local/bin/attention-native-host && gcc -O2 -Wall deploy/attention-test/observer.c -o /usr/local/bin/attention-observer -lX11 -lXtst && gcc -O2 -Wall deploy/attention-test/editing-observer.c -o /usr/local/bin/attention-editing-observer -lX11 -lXtst && touch /run/agentlane-attention-test && chmod 0444 /run/agentlane-attention-test
ENV DISPLAY=:99 AGENTLANE_PRIVATE_DISPLAY=1
USER node
CMD ["node", "deploy/attention-test/start.mjs"]
