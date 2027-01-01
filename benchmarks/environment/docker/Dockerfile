# The short shell shim only bootstraps the TypeScript interpreter. All benchmark,
# preparation, lifecycle and telemetry logic is TypeScript. The Ubuntu candidate
# installs these OS/Node prerequisites at run time; prepared-core does it at build.
FROM ubuntu@sha256:9a04f13b3f80ef056361e30868593b1cfd2279fe19e4081cb93a90bf56819d6a AS runtime-install
ENV DEBIAN_FRONTEND=noninteractive
ENV NODE_BOOTSTRAP="apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils git libstdc++6 python3-venv && curl --fail --location --retry 2 https://nodejs.org/dist/v22.23.4/node-v22.23.4-linux-x64.tar.xz -o /tmp/node.tar.xz && printf '1805bcd35e6815559bd2eb97db438d3fdb0eb3a5e6a977b7c1badca76337e9ce  /tmp/node.tar.xz\n' | sha256sum -c - && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 && rm /tmp/node.tar.xz && rm -rf /var/lib/apt/lists/*"
COPY benchmarks/environment /opt/benchmarks/environment
COPY packages/workflow-runtime/src/process.ts /opt/packages/workflow-runtime/src/process.ts
COPY toolchains/spec-kit/pyproject.toml toolchains/spec-kit/uv.lock /opt/spec-kit/
# Bootstrap exactly pnpm's registry tarball and optional native executable;
# package lifecycle is deliberately enabled ONLY for this pinned tool bootstrap.
# The application install in bootstrap.ts remains frozen + script-disabled.
RUN mkdir -p /opt/pnpm
ENV PNPM_HOME=/opt/pnpm/node_modules/.bin
ENV PATH=/opt/pnpm/node_modules/.bin:$PATH
WORKDIR /opt/benchmarks/environment
ENTRYPOINT ["/bin/bash", "-ec", "if ! command -v node >/dev/null; then eval \"$NODE_BOOTSTRAP\"; fi; if ! command -v pnpm >/dev/null; then npm install --prefix /opt/pnpm --ignore-scripts=false --no-audit --no-fund --no-package-lock pnpm@12.18.0; fi; exec node --experimental-strip-types /opt/benchmarks/environment/src/in-container.ts"]

FROM runtime-install AS prepared-core
RUN eval "$NODE_BOOTSTRAP" && npm install --prefix /opt/pnpm --ignore-scripts=false --no-audit --no-fund --no-package-lock pnpm@12.18.0 && node --experimental-strip-types /opt/benchmarks/environment/src/in-container.ts --prepare
