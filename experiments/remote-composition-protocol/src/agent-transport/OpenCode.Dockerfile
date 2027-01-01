# Parent supplies the digest-pinned Ubuntu already present locally.
ARG UBUNTU_IMAGE
FROM ${UBUNTU_IMAGE}
ARG OPENCODE_SHA256
# Build context contains ONLY this Dockerfile and the verified Linux binary.
COPY opencode /usr/local/bin/opencode
RUN test -n "$OPENCODE_SHA256" \
 && printf '%s  /usr/local/bin/opencode\n' "$OPENCODE_SHA256" | sha256sum -c - \
 && chmod 0755 /usr/local/bin/opencode \
 && mkdir -p /workspace /qualification-home/config /qualification-home/data /qualification-home/cache
WORKDIR /workspace
# No package installation, credentials, auth state or host runtime mounts.
CMD ["tail", "-f", "/dev/null"]
