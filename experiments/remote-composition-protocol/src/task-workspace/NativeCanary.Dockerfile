# Parent only: BASE is the reviewed offline qualification image@sha256 digest,
# with experiment source/dependencies plus standalone 2.1.237 already present.
# No installers, credentials, config, host home, or native CLI invocation at build.
ARG BASE
FROM ${BASE}
USER 1000:1000
WORKDIR /opt/product
ENV TMPDIR=/tmp
ENTRYPOINT ["node_modules/.bin/tsx", "src/task-workspace/native-bash-preflight.ts"]
