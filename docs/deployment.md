# Pinned deployment catalog loader (private candidate)

Lane A of task-16a.12.7.6 adds `packages/workflow-tools/src/deployment.ts`.
This is a read-only foundation, not authoring/publication, admission, execution,
Spec Kit replacement, live Actions wiring, production activation or full cutover.
It does not interpret or qualify Spec Kit step semantics. An eventual execution
adapter must validate those semantics and its own resource use before execution.
Existing live catalogs are not automatically migrated to this stricter profile.

## Authority and identities

Call `loadDeployment(config, read)` from a trusted host. Configuration is strict:

- `deployment`: existing contract pin `{repository, commit, path}` for a JSON catalog;
- `runtime`: separately supplied release pin, never defaulted from source/caller SHA;
- `sources`: existing source-vector schema, including unchanged dependency context;
- `supportedCapabilities`: host-supported names (not workflow-supplied authority).

The injected `DeploymentRead` accepts an exact pin plus `maxBytes`. It must fetch
only that immutable regular Git blob, enforce the byte limit during transport,
and return `{repository, commit, path, type: 'file', text}`. Missing objects must
reject. No checkout, branch resolution, network, filesystem or credentials are
built into this portable module. Host authorization and cancellation/deadlines
belong in the injected reader. The loader rechecks identity, regular-file type,
UTF-8 byte size and aggregate limits; it cannot prevent an untrusted transport
from allocating an oversized response before returning it.

The result contains strict shared descriptors, definition text, each workflow's
resource pins/text, and `provenance: {runtime, deployment, sources}`. `closure`
contains exactly catalog + definitions + explicit leaves, deduplicated in stable
first-read order, all at the deployment repository/commit. Source and deployment
may name the same repository at different commits. Runtime is a locator, not
loaded or inferred. Returning metadata grants no execution or methodology approval.

## Supported explicit resource profile

The JSON catalog is an array of strict `{path}` entries (at most 32). Definition
paths end in `.yml` or `.yaml`, in a workflow-owned directory. YAML uses the
existing `schema_version: '1.0'`, `workflow: {id, name, version}` and `x-host`
conventions. `x-host` must supply the existing descriptor's `inputSchema`,
`outputSchema`, `capabilities`, `effects`, and `qualification`. An optional
`module` must be explicitly listed in `x-portable.files`. No descriptor schema
is redefined; the shared descriptor validates the result.

`x-portable` supports only `files` (required, at most 32 exact paths) and `inputs`
(optional bounded names). Example definition metadata:

```yaml
schema_version: '1.0'
workflow: {id: inspect, name: Inspect, version: '1'}
x-host:
  inputSchema: {type: object}
  outputSchema: {type: object}
  capabilities: [pi-native]
  effects: read
  qualification: []
x-portable:
  files: [workflows/inspect/prompt.md]
```

Paths are **repository-relative**, not relative to the YAML. Each must remain
under the definition's directory, pass the shared strict path schema, and name
one regular text leaf. No globs, URLs, remote pins, substitutions, parent traversal,
`.git`, directory trees, self-reference, YAML resource nesting or transitive
resource manifests are supported. Leaf contents are opaque: Markdown links,
prompt prose, imports and commands are not dependency declarations and are never
scraped or followed. Execution consumers must not discover extra dependencies
from these leaves. Workflows needing nested resource graphs or implicit runtime
imports are outside this profile; declare all required opaque leaves explicitly
and use a separately qualified adapter. Cycles cannot be expressed in this flat
profile; self/YAML references are rejected rather than recursively expanded.

Duplicate catalog paths, workflow IDs, declared paths and capabilities fail.
File/directory prefix collisions fail. Unknown hosted/portable metadata,
unsupported capabilities/effects, missing resources and nonregular blobs fail.
No partial result is returned on failure. YAML 1.2 only: duplicate keys, aliases,
anchors, explicit tags, merges, multiple documents and parser warnings fail.
Mapping keys must be strings at every nesting level, checked before conversion
to JavaScript so numeric/string key collisions cannot silently overwrite metadata.
The reserved merge key `<<` is rejected only as a mapping key; quoted literal
values such as `const: "<<"` and qualification strings remain supported.
This intentionally rejects some otherwise valid YAML to avoid ambiguity.
Bounds: 128000 UTF-8 bytes per file, 2048000 aggregate bytes, 256 unique files,
and 64 YAML AST ancestor levels. NUL-containing leaves are rejected.

## Reproduce package checks

Use the existing Node >=22.19/npm setup; no new Nix environment is required.
`yaml` is the released exact `2.8.2` dependency with locked integrity; no existing
pins or scripts changed. From `packages/workflow-tools`:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm test
npm run bundle
```

Deployment tests also bundle this module for browser/workerd conditions with no
external imports. This proves bundling, not deployed workerd/browser acceptance.
The existing Pi/MCP bundles and foundation tests remain required. The loader is
not added to any existing adapter export or live service. For task-local search,
when `rg` is absent, the inspected runner fixture's pinned nixpkgs can be reused:
`nix shell github:NixOS/nixpkgs/b6018f87da91d19d0ab4cf979885689b469cdd41#ripgrep --command rg ...`.
This is a scoped inspection tool, not a package runtime requirement.
