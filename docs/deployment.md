# Pinned native deployment package loader (private candidate)

`packages/workflow-tools/src/deployment.ts:loadDeployment` is the maintained,
read-only native-package discovery boundary. Milestone 1a replaces its earlier
`x-host`/`x-portable` explicit-leaf profile in place; there is no second loader or
backend selector. It is not admission, execution, scheduling, authoring/publication,
production Actions wiring or the completed runtime cutover.

## Authority and transport

Call `loadDeployment(config, {read, list})` from a trusted host. Configuration has:

- `deployment`: exact `{repository, commit, path}` pin for the JSON catalog;
- `runtime`: independent release pin, never defaulted from source/caller SHA;
- `sources`: source vector, including unchanged dependency context;
- `supportedCapabilities`: retained host configuration, not graph-derived authority.
  Discovery does not compare native `requires` against this list or grant permissions.

`read({repository, commit, path, maxBytes})` returns an immutable regular text Git
blob as `{repository, commit, path, type: 'file', text}`.
`list({repository, commit, path, maxEntries})` returns the complete package directory
inventory as `{repository, commit, path, entries: [{path, type: 'blob', mode}]}`.
Listing entry paths are exact repository-relative paths, with regular Git modes
`100644` or `100755`. The transport must enforce bounds during retrieval and return
complete listings or reject. Completeness is trusted transport responsibility: the
portable loader cannot detect a dishonest omission. It validates the returned
identity, ownership, modes, duplicates and complete aggregate inventory before any
definition/resource body fetch. There is no checkout or mutable worktree scan.

`src/deployment-git.ts:gitDeploymentTransport(directory, repository, signal)` is the
separate Node-only implementation beside source-Git code. The host binds an explicit
repository name to a local Git store. It uses complete bounded `git ls-tree` at the
exact revision and `git cat-file` for untrimmed, strictly decoded UTF-8 blobs. Missing
or wrong trees, symlinks, submodules, excessive output and Git failures reject;
no branch resolution, lazy fetch, network or worktree bytes are used. Before **either**
read or list accesses a path, hardened `git cat-file -t <exact SHA>` must return
`commit`; root trees, annotated tags, blobs and missing objects refuse. Tags are not
peeled into commits. Thus invalid object pins cannot materialize catalog or package
bodies. The portable
loader has no Node imports. Host authorization remains outside either transport.

## Native packages and discovery

The catalog remains an array of strict `{path}` selections (at most 32), not a file
inventory. Selected definitions end in `.yml` or `.yaml` and live in a package-owned
directory. The loader lists each unique package root once and deduplicates all
shared closure bodies. Nested selected roots can share closure; each root's listing
must independently be complete. YAML companions, prompts and scripts are included
unchanged. No links, imports, script strings or prose are heuristically followed.

Definitions declare ordinary native `schema_version: '1.0'` and
`workflow: {id, name, version}`. No host module, custom policy sidecar, `x-host` or
`x-portable` is required. Discovery projects native identity and the actual declared
`inputs`/`outputs` maps into the historical descriptor fields `inputSchema` and
`outputSchema`, with explicit `interfaceEncoding: 'spec-kit-native'`. Existing legacy
descriptors may omit `interfaceEncoding` (normalized to `'json-schema'`) or explicitly
use `'json-schema'`; their existing schemas remain unchanged. Discovery output contracts
and tool descriptions expose the discriminator. Consumers must inspect it before
interpreting either field: only `'json-schema'` may be passed to a JSON Schema validator
or schema-based form generator. Native declarations must be treated as native metadata
or delegated to Spec Kit, never silently interpreted as unconstrained JSON Schema.
This is interface metadata, not execution authorization. The loader does not synthesize
JSON Schema, validate the full graph, infer
roles or implement scheduling. Those semantics remain the pinned native engine's.

Descriptors use `effects: 'workflow-owned'`, `capabilities: []` and
`qualification: []`. Arbitrary native shell is not falsely labeled read-only.
Native **`requires` is advisory metadata, never an authorization ceiling or grant**.
An empty capability list is not permission to run unbounded shell/scripts. Existing
trusted capability admission remains required for later execution, and authored
shell is not an OS sandbox or credential-isolation guarantee.

The result retains descriptors, unchanged definition text, each workflow's other
package resources, independent `provenance: {runtime, deployment, sources}`, and the
exact deduplicated `closure` in first-read order. Runtime is a locator, not fetched
or inferred. Different pins for the same repository remain distinct identities.

## Fail-closed bounds

All roots validate before resource fetch: exact listing identity, package ownership,
selected-definition presence, duplicates, file/directory prefix ambiguity, regular
modes, aggregate count and path depth. The catalog counts toward the 256 unique-file
maximum. Each body is at most 128000 UTF-8 bytes; the closure is at most 2048000 bytes.
NUL and invalid UTF-8 resources are unsupported. Resource paths have at most 64
components and satisfy the existing bounded relative path contract (no traversal,
`.git`, globs or URLs).

Definitions retain strict YAML 1.2 checks: duplicate keys, aliases, anchors, explicit
tags, merge keys, multiple documents and parser warnings reject. Every mapping key
must be a string before conversion to JavaScript. Literal `"<<"` values remain
valid; `<<` mapping keys do not. YAML AST ancestor depth is limited to 64. Companion
files remain opaque text, not additional graph-validation targets. No partial result
is returned after a refusal.

## Verification and integration boundary

From `packages/workflow-tools`, run `npm test`, `npm run check` and `npm run bundle`.
Deployment tests bundle for browser/workerd with no surviving Node/external imports;
this is not deployed browser/workerd acceptance. The actual-Git tests cover pinned
bytes despite dirty/untracked files, missing/wrong trees, symlinks and submodules.

For the deterministic native witness, set `SPECKIT_CLI` to the existing pinned
`specify` executable when running the tests. It materializes unchanged pinned package
bytes into a disposable project, installs with native `workflow add --dev`, then
**executes** an installed-ID parent/child fixture with arbitrary authored step labels,
explicit scalar input/output and a package-relative YAML companion. It performs no
provider inference or network operation. Without that environment variable, this
native test is explicitly skipped (ordinary actual-Git tests still run).

The active `packages/workflow-runtime/src/spec-kit-executor.ts` executor remains unchanged and
still has its old `x-portable` restrictions. Loader discovery is not its production
integration. Milestone 1b still needs generic invocation/session serialization and
the production native invocation package, followed by active executor/admission
integration within milestone 1. Clean-runner restoration, authenticated gates,
review publication and mobile dogfood readiness remain later acceptance work.
