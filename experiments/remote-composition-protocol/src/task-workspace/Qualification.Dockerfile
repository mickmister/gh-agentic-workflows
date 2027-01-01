# Parent builds only. Context: experiments/remote-composition-protocol, including
# installed node_modules. BASE must be a parent-approved Linux image@sha256 digest
# with Node, pnpm, git, rg and standalone Claude already installed; no installers.
ARG BASE
FROM ${BASE}
USER root
WORKDIR /opt/product
COPY . .
RUN test -x /usr/bin/git && command -v rg && command -v node && command -v pnpm \
    && node --version && pnpm --version && git --version && rg --version \
    && mkdir -p /qualification && chown 1000:1000 /qualification
USER 1000:1000
ENV TASK_WORKSPACE_PRIVATE_ROOT=/qualification
ENV TASK_WORKSPACE_PARENT_LIVE=disposable-linux-docker
# Offline-only default. Live SDK qualification remains gated and must not receive auth.
ENTRYPOINT ["node_modules/.bin/tsx", "src/task-workspace/credential-preflight.ts"]
