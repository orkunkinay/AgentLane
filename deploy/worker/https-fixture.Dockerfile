# Synthetic TLS namespace fixtures only. Use a prebuilt local runtime tag.
ARG WORKER_IMAGE=localhost/agentlane-qualification:worker
FROM ${WORKER_IMAGE}
USER 0:0
RUN apk add --no-cache 'iproute2=7.3.0-r1' 'libnss-tools=3.135-r0'
USER 1000:1000
