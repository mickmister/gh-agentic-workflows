# Preview local workspace delivery

`preview.ts` exports `createPreviewWorkspace(host)` with the asynchronous
`prepare`, `candidate`, `check`, and `integrate` handoff. It is a component for the
native TanStack develop worker, not a new workflow engine or backend selector.
The types are local structural declarations pending canonical develop-lane types.
No live agent, credentials, remote Git operation, or product task is enabled here.

For the optional local credential-free provisioner and offline Varlock assessment,
see [preview-provision-README.md](preview-provision-README.md). It creates a private
clone-owned worktree and staging destination without changing source product refs.

## Trusted-host setup (required, not supplied by this module)

- Own an **exclusive**, canonical absolute Git worktree for one run. Both native
  role processes use the returned `Work.cwd`. Start clean at the destination tip;
  the local `refs/heads/...` destination must be a direct (not symbolic) branch
  ref and must not be checked out in any worktree.
  Provisioning, process isolation, tool permissions and durable authority belong
  to the host. This adapter does not allocate a worktree, launch agents or sandbox
  arbitrary code. Do not grant workers access to the trusted destination/ref store.
- Supply canonical `owner/name` membership, destination, absolute native check
  executables and argument arrays. Checks execute in that same cwd, with the same
  tree as the detached squash commit; HEAD remains the worker series tip so a
  repair can append commits in the same role session. Checks must be tree-based,
  not depend on HEAD equalling the squash SHA. No shell is added implicitly.
- Supply a credential-free explicit environment: only `PATH`, `LANG`, `LC_ALL`,
  `TZ`, `TMPDIR` are allowed. Nothing is inherited from the invoking process.
  Git also disables global/system configuration, hooks, signing, fsmonitor,
  prompting and transport protocols. Repository-local configuration and installed
  tools must be host-trusted. `localCredentialFree: true` is a host attestation,
  **not** detection or containment. Checks run repository code and are not safe
  against hostile code without external OS isolation. Keep the real-credential
  gate closed. No production default or offline fallback is provided.
- Implement `verifyReview(candidate, review)` from independent trusted reviewer
  authority bound to `candidate.commit`. A matching JSON approval is insufficient.
  Do not implement this as `async () => true` in production. Check attestations are
  retained in this adapter instance, not accepted merely because `ok` is true.

## Delivery contract

`prepare({runId, workspace, task})` pins clean HEAD and destination once.
`candidate(work, changes)` uses existing `workspace-ranges` schemas and assertions,
then proves the **entire ordered linear parent chain** from original base to current
HEAD, exact membership/task/base, and clean materialization. Repairs must preserve
all earlier submitted commits as a prefix, not replace them with a partial series.
Each candidate is an unreferenced single-parent squash object with that exact tree
and the original base as parent. Returned values contain JSON only.

`check(candidate)` runs the host's nonempty check list against that tree. A command
that completes with a nonzero exit produces `ok:false`, allowing repair. A launch
failure, signal termination, or tree, worktree, HEAD or destination drift instead
stops the instance: uncertain effects are never automatically replayed. Rechecking
invalidates the previous result first. Check stdout and stderr are discarded using
ignored process descriptors, so verbose successful checks have no output-buffer
limit. Git metadata enumeration is collected without a fixed byte ceiling;
available host memory remains a practical constraint. Diagnostics are withheld. Submodules and all untracked
or ignored files are rejected: dependency materialization must be deliberately
compatible with this strict clean-tree contract, not silently exempted.

`integrate(candidate, check, review)` requires the recorded successful check and
independent approval of the same squash SHA. It revalidates after the reviewer
verifier returns, then atomically compare-and-swaps the unchanged local destination
from original base to the single squash descendant. Publication uses a prepared
`git update-ref --no-deref --stdin` transaction, then verifies direct destination
identity again **while its ref lock is held**, before committing. This matters on
installed Git 2.39: `--no-deref` with an expected old OID alone can replace a
same-OID symbolic ref. Preparation and ordinary revalidation also reject symbolic
destinations. No symbolic target is followed or updated. No push, force push, checkout,
worker-history merge or reset occurs. Worker HEAD remains on its original series.
The integration result is `{commit}`; interview collection is a later, separate
agent-lane concern and does not alter delivery success.

Concurrent calls are refused. Unexpected errors stop the instance; successful
integration also stops it. There is no automatic replay or durable resume. If a
process dies during an effect (especially ref update), the trusted host must
inspect/reconcile actual state before deciding what to do. In-memory pins are not
a workflow journal or a replacement for native persistence. Exclusive host control
is required to rule out transient mutation/restore and races between revalidation
and ref update. Git's ref lock plus direct-identity inspection protects final
publication from cooperating Git ref writers; external filesystem tampering and
other worktree activity still require exclusive trusted-host ownership.

## Focused offline qualification

From `experiments/remote-composition-protocol`, using installed dependencies only:

```sh
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/tsx --test src/task-workspace/preview.test.ts
```

Tests create disposable real Git repositories and exercise behavioral checks,
same-session append-only repair, squash-tree equality, mutations during checks,
stale review, destination movement, incomplete series, forged check results,
independent review authority and HEAD drift. Regressions also reject initially
symbolic destinations and same-SHA symbolic substitutions (including during
review), prove protected checked-out targets and worker refs remain unchanged,
stop on missing executables or signal termination, and pass checks emitting
12 MiB on each output stream. They do not execute
`develop.example.ts`, run product tasks, launch models, or establish live/native
role-session or restart qualification. Parent integration must supply canonical
types, native worker wiring, trusted reviewer authority, isolation and persistence;
none is inferred here. Historical task-workspace/pilot entry points are unchanged.
