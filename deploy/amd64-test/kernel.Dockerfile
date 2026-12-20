FROM node:24-bookworm@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f
USER root
RUN apt-get update && apt-get install -y --no-install-recommends linux-image-6.1.0-59-cloud-amd64=6.1.195-1 initramfs-tools busybox && rm -rf /var/lib/apt/lists/*
