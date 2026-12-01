# Agent environment and cache API

Git-first authoring uses the existing assigned-source `files write` capability:
agents edit ordinary Nix files, locks and scripts without a central proposal or
environment registration. The `environment` operations below remain the explicit
legacy central-S3 adapter; they do not address Git-owned files.

## Git-owned authoring and evidence

Implementers include changed setup files in final `paths` and
`environment.declarationPaths`, with `maintenance:{disposition:"git",reason:"..."}`.
The host freezes the candidate and records exact regular-file Git blobs/modes or
deletions in `cycles/<cycle>/environment.json`. Each declaration must actually change
in the candidate. This is source evidence, not a realized profile or full recipe.
Testers reproduce setup from their isolated candidate worktrees and private HOME.
Ad-hoc `nix shell` and `nix profile install` do not update the Git declaration.

The injected `.github/development/project-environments.md` teaches this path and
explicit legacy compatibility together. Existing workflow authorization still applies;
sibling reads grant no write access. A Git error must not silently select S3 instead.

## Discover and inspect

The Pi extension exposes `workspace_operation`. Its description tells the agent to
start with `{area:"help"}`. The development role prompt also includes
`.github/development/project-environments.md`, and its assignment describes project
inspection and verification. Help reports the actual role capabilities.

```json
{"area":"help"}
{"area":"environment","operation":"list"}
{"area":"environment","operation":"read","args":{"name":"web"}}
{"area":"environment","operation":"read","args":{"name":"web","path":"flake.nix","offset":0}}
```

Follow `nextOffset` to finish reading. Discovery lists the assigned repository's
captured aliases, purposes, note previews and ancestry. It is not an organization
or cross-workspace catalog. Pinned sibling Git source is available separately via
`area:"workspace"`, operations `members`, `list` and `read`.

## Prepare and restore

```json
{"area":"environment","operation":"materialize","args":{"name":"web"}}
{"area":"environment","operation":"restore","args":{"name":"web"}}
```

Materialize returns an isolated directory, flake path, notes and checks. Restore
combines cache lookup, signed-receipt verification and import; there is no separate
agent-facing check-only or arbitrary cache-upload operation.

- `hit`: exact recipe, imported and verified profile.
- `warm`: prior compatible cache entry seeds store paths; realize the current inputs.
- `miss` / `disabled`: provision normally with Nix or justified native setup.
- Transport, permission, signature and content failures are errors, not misses.

Implementers and testers can materialize/restore. Reviewers inspect only. The host
holds private-store credentials; the agent's command environment does not receive
them. A cache result never reuses application test results or grants approval.

For commands, use an explicit flake or returned profile each time:

```sh
nix develop path:/absolute/materialized/environment#web --no-update-lock-file --command node --version
```

The current shell capability is `area:"execute", operation:"run", args:{argv:[...],
seconds?:1800}`. Environment exports do not persist between tool calls. Nix does
not automatically cache mutable npm, pnpm, Gradle or Cargo build outputs.

## Legacy authoring and remaining migration gap

Implementers can call `write`, `propose`, or `create` when no environment exists.
These save central S3 definitions/proposals; they do not create a Git diff or PR.
Trusted qualification/signing/default activation are separate operations today.

Git source authoring and candidate-bound reporting are supported, but these legacy
cache operations are not yet a Git environment resolver. Bounded complete-input
snapshots, requested/actual recipe resolution, shared runtime preparation and optional
`nixRecipeId` remain follow-up work. Trusted cache publishing remains separate from
ordinary authorized configuration edits.
