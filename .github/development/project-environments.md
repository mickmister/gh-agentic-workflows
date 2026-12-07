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

Commands share a persistent private HOME within one role and cycle. Each evaluator's
HOME is separate: reproduce setup from the candidate for checks you choose to run.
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

## Cache and evidence boundaries

There is no central environment catalog, proposal API or default binding in S3.
Inspect Git-owned setup through files and pinned workspace reads. Implementers
edit assigned source; testers and reviewers can reproduce candidate setup and run commands.
The retired area:environment operations are not supported. Report Git configuration
or evaluation errors directly rather than selecting a different setup silently.

Signed Nix binaries and private execution evidence can still use S3. Credentials
remain host-side. Trusted cache qualification/publication is separate from source
authoring and never approves task work or reuses its test verdict. The current
fixed-recipe host prefetch and Git-owned project qualification workflow are not a
generic agent-facing recipe resolver; that integration is separate work.

## Final environment evidence

Implementers include an environment object in final JSON:
{"summary":"setup used and actually exercised",
 "declarationPaths":["changed setup files also included in paths"],
 "limitations":["unavailable verification or external prerequisites"],
 "maintenance":{"disposition":"git|unchanged|temporary","reason":"why"}}.

Use git for durable configuration changes in the candidate; it requires nonempty,
distinct changed declaration paths. The host binds these to candidate Git blobs
(or explicit deletions). This proves source persistence, not environment realization,
complete Nix input closure, fresh-runner validation, cache publication or approval.
Use unchanged for no setup changes or temporary for explained task-local setup.
Use empty arrays when appropriate. Report non-Nix and ad-hoc installs too.

Evaluators inspect the environment report, candidate setup and actual commands.
The tester reproduces setup in its own HOME and runs nonempty required checks.
Role worktrees on one runner are not independent fresh-runner qualification.
