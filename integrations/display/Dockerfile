FROM alpine@sha256:28bd5fe8b56d1bd048e5babf5b10710ebe0bae67db86916198a6eec434943f8b
RUN apk add --no-cache xvfb xauth xterm xdotool xwd imagemagick font-dejavu
COPY session.sh /usr/local/bin/agentlane-display
RUN chmod 0555 /usr/local/bin/agentlane-display
USER 65534:65534
