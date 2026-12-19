FROM agentlane-platform-worker-20261219:fixture
USER root
RUN apt-get update && apt-get install -y --no-install-recommends iproute2 libnss3-tools && rm -rf /var/lib/apt/lists/*
USER node
