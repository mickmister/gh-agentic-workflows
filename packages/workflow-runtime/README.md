# Node workflow runtime

Private workspace `@workflow/runtime` owns reusable Node execution mechanics:
immutable Git resource reads, bounded command/source I/O, authenticated local tool
transport, Pi/native capture, session invocation, cancellation/drain, execution
observation and Nix cache mechanics. Spec Kit alone schedules workflows.

## Ownership

- `src/`: portable Node mechanics. It must not import `agent-workflows/` or
  `.github/` host policy. The invocation resource is under
  `resources/spec-kit/agent-invocation/`.
- `../workflow-tools/`: independently locked browser/workerd-safe contracts,
  immutable deployment loading, admission, recovery and invocation authority.
  Do not replace its dependency closure with the root Node workspace closure.
- `../../agent-workflows/qrspi/`: authored methodology, routing, approvals,
  role-specific tools, result completion and workflow-selected timeout policy.
- `../../.github/integrations/workflows/`: Actions, GitHub credentials/output,
  configured host construction, live host observation and review transport.
- `../../vendor/qrspi/`: unchanged pinned upstream methodology snapshot.
- `../../tests/conformance/`: relocated native, restoration and fixture witnesses.

## Development (repository root)

```sh
# Root .npmrc encodes this qualified peer mode for all root CI callers.
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @mickmister/workflow-tools install --frozen-lockfile --ignore-scripts
uv sync --project toolchains/spec-kit --frozen --python 3.12.16 --no-dev
pnpm run check
pnpm run test:runtime
pnpm --filter @mickmister/workflow-tools test
pnpm --filter @mickmister/workflow-tools run bundle
```

Exact Node workspace dependency resolution is owned by the root workspace lock;
this is not an independently installable or published package. Pins remain Spec
Kit 1.4.3 and Pi 1.5.2. Root checks recursively cover runtime, authored workflows,
GitHub integrations and conformance rather than checking an obsolete mixed folder.

## Trusted Pi launch configuration

The runtime launcher does not select workflow code from socket credentials.
Trusted QRSPI adapters select their own `workspace-extension.ts` using
`helpers/launch-config.ts`; generic invocation selects the runtime's operation-only
extension. `src/launch-config.ts` writes/validates a private, bounded configuration
binding an absolute regular TypeScript module to its SHA-256. This host-only input
must never be populated from model/workflow arguments. It establishes provenance,
not a sandbox against malicious trusted host code. Native-policy launches reject
additional launch extensions; CLI extension/provider/tool widening is refused.

## Authority and qualification limits

`run-observations.ts` is a local observation/uncertain-admission cache, not remote
conditional authority. The legacy `PrivateStore` path relies on Actions concurrency
and ordinary object PUT; it is not CAS. See `legacy/README.md`. Production canonical
admission still requires a trusted immutable closure resolver, policy/host factory
and conditional records; never fall back to ordinary PUT for that authority.

Do not infer methodology acceptance from a completed engine, native session or
passing test. Single-turn invocation does not remove AgentResult's workflow-owned
completion-follow-up protocol. Immutable records, explicit overflow, origin-only
session lifecycle and cancellation/uncertain-effects fencing remain required.

Historical environment/toolchain locks and receipts are retained byte-for-byte;
new paths and installations require a separately proposed and reviewed resource
closure. `tests/conformance/workflow-v2/inventory.ts --record-proposed-lock` requires
an explicit new private output file and will not overwrite a historical lock.
The model-backed historical restoration driver must not be replayed as a local
qualification shortcut. No provider, clean-runner, production or human-approval
acceptance is implied by synthetic loopback tests.
