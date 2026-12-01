# Agent environment and cache API

This describes the current central-S3 development adapter. Git-first authoring is
the selected next direction, not implemented by these operations yet.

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

## Current authoring and its migration gap

Implementers can call `write`, `propose`, or `create` when no environment exists.
These save central S3 definitions/proposals; they do not create a Git diff or PR.
Trusted qualification/signing/default activation are separate operations today.

The next design uses normal Git Nix files and locks in project/deployment repos or
the future monorepo. Agents choose/create/modify configurations under user policy;
the host supplies authorized I/O, cache verification and evidence. No mandatory
proposal ceremony is needed for ordinary authorized provisioning. Cache publishing
can remain a trusted automated job without becoming a human approval for each edit.
