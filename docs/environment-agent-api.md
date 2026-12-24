# Agent environment and cache API

## Git-owned authoring

Agents inspect ordinary Nix files, locks, scripts and CI through `area:"files"`
in their assigned worktree or read exact sibling Git source with `area:"workspace"`.
An authorized implementer edits assigned source with `files write` or `execute run`.
No central catalog, proposal, S3 binding or environment registration is required.
The old `area:"environment"` operations and S3 definition store have been removed.

Start with `{area:"help"}` to inspect actual role capabilities. The injected
`agent-workflows/development/project-environments.md` teaches source ownership, immediate
provisioning, per-command activation and durable versus task-local dependencies.
Sibling reads do not grant writes. Reviewers inspect only; testers execute checks
without publishing source. Git/evaluation errors do not select an S3 fallback.

## Provision during a workflow

Executing roles use `area:"execute", operation:"run", args:{argv:[...],seconds?:1800}`.
Use a pinned `nix shell` immediately when needed. For repeated commands, explicitly
enter the selected bounded flake, for example:

```sh
nix develop path:/absolute/bounded/environment#web --no-update-lock-file --command node --version
```

Shell exports do not persist between tool calls. `nix shell` populates the store;
`nix profile install` changes the targeted local profile. Neither updates reusable
Git configuration or another role's PATH. Record useful dependencies in the right
development shell/lock and deliver them with the source. The tester reproduces
setup from its candidate worktree and separate private HOME. Mutable npm/Gradle/Cargo
outputs are separate caches, not automatically part of a Nix closure.

## Candidate-bound environment evidence

Implementers return changed setup files in `paths` and `environment.declarationPaths`,
with `maintenance:{disposition:"git",reason:"..."}`. Other dispositions are `unchanged`
and `temporary`; the retired `proposed` disposition is rejected. The host freezes
the candidate and records changed regular-file blobs/modes or explicit deletions
in `cycles/<cycle>/environment.json`. This proves source persistence, not Nix
realization, complete input closure, independent fresh-runner validation or approval.

## Binary cache and remaining integration

S3 still stores signed binary-cache objects/receipts and private execution evidence.
`development-main.ts` retains fixed-recipe prefetch; `project-nix-cache.yml` qualifies
Git-owned declarations using schema-1 requests and exact source vectors. Its source
preparation reads Git without S3 credentials. Signing, publication and fresh-reader
checks remain separate phases. See [project cache](project-nix-cache.md).

There is currently no generic agent-facing cache restore operation. Bounded
complete-input preparation, optional `nixRecipeId` resolution, and shared Docker/
Actions runtime integration remain planned work. Do not describe the removed
definition API as a Git recipe resolver or silently reuse it.
