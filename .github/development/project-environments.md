# Git-owned environments and project setup

Use the task and relevant project source to determine setup. Inspect instructions,
Nix files, package-manager locks, scripts and CI before replacing working procedures.
Use workspace members/list/read for pinned sibling source. These reads grant no
sibling write authority. Your files tools target the selected-member worktree.

Prefer scoped pinned Nix environments for reproducible toolchains. An authorized
implementer can create or edit ordinary Nix files, locks and setup scripts in the
assigned project/deployment repository with files write. No environment registration,
central proposal, or additional per-edit approval is required by this host. Follow
the selected workflow's existing authority. If the right owner is another repository,
report that to the parent; do not write outside your assignment.

For a missing tool, use a pinned nix shell command immediately when authorized.
Record useful durable dependencies in the appropriate Git-owned development shell
and lockfile; retain existing project conventions. Include all changed setup files
in final paths and environment.declarationPaths so the host commits and records
their exact candidate Git blobs. New Nix files need an explicit bounded path input
or Git-visible source snapshot before use: an implicit Git flake omits untracked
files. Do not snapshot the entire workspace or include credentials/generated state.
Do not change the assigned commit yourself; the host freezes the candidate.

Ad-hoc nix shell use populates the Nix store, not the reusable project declaration.
nix profile install changes the targeted local profile, not the project's flake.
Neither makes a tool available automatically to other roles. Agents choose useful
dependencies; the host does not infer them from every installed package. Explain
task-local installations rather than claiming they were durably recorded.

Commands share a persistent private HOME within one role and cycle. Tester HOME
is separate: reproduce setup from the candidate before required verification.
Shell exports do not persist between commands. Explicitly enter the selected
environment for each command, for example nix develop path:<bounded-flake>#<shell>
--no-update-lock-file --command .... Do not rely on mutating the running agent's PATH.

Nix can coexist with pinned native tools and project scripts. Do not impose a Nix
migration on unrelated work. Nix does not supply missing macOS/Xcode, hardware,
credentials or services. Report specific blocked prerequisites; do not claim an
available substitute test is equivalent. npm/Gradle/Cargo mutable outputs and test
verdicts are not automatically cached in Nix.

Command descendants are cleaned up when their owning command ends. Start local
services, wait for readiness, run checks and clean up in one foreground project
command with a cleanup trap. Do not change host credentials or trusted cache keys.

## Explicit legacy central-S3 compatibility

The environment tool's list/read/materialize/restore/write/propose/create operations
still address legacy central S3 definitions, not Git files. Use them only when an
assigned legacy binding is useful; they are not prerequisites for Git authoring.
Never switch to them silently after a Git configuration or evaluation error.

- list discovers bound aliases and immutable references; read inspects notes/files.
- materialize {name,proposalRevision?} returns a private flake outside source.
- restore {name,proposalRevision?} verifies/imports cache paths. hit is the exact
  legacy recipe; warm only seeds prior paths. miss/disabled allow normal provisioning;
  auth/network/signature/content failures are errors. Cache never reuses task tests.
- write {name,path,content,executable?}, propose {name,reason,paths?,...}, and create
  {definition,reason} retain the historical S3 lifecycle for explicit compatibility.
  They do not create Git changes or activate defaults. Changed materialized legacy
  files must still match a saved proposal or have a reasoned temporary disposition.
  A git disposition alone does not persist a modified legacy draft.

Testers may materialize/restore and read saved proposals, but not edit/propose them.
Reviewers inspect only. Storage/signing credentials remain host-side. Trusted cache
qualification/publication is separate from authoring and does not approve task work.

## Final environment evidence

Implementers include an environment object in final JSON:
{"summary":"setup used and actually exercised",
 "declarationPaths":["changed setup files also included in paths"],
 "limitations":["unavailable verification or external prerequisites"],
 "maintenance":{"disposition":"git|unchanged|temporary|proposed","reason":"why"}}.

Use git for durable configuration changes in the candidate; it requires nonempty,
distinct changed declaration paths. The host binds these to candidate Git blobs
(or explicit deletions). This proves source persistence, not environment realization,
complete Nix input closure, fresh-runner validation, cache publication or approval.
Use unchanged for no setup changes, temporary for explained task-local setup, or
proposed only for a real legacy S3 proposal with a host receipt. Use empty arrays
when appropriate. Report non-Nix and ad-hoc installs too.

Evaluators inspect the environment report, candidate setup and actual commands.
The tester reproduces setup in its own HOME and runs nonempty required checks.
Role worktrees on one runner are not independent fresh-runner qualification.
