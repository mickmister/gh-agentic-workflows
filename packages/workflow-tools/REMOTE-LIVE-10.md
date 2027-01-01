# Live-10 — bridge-local diagnostics before sanitization

Incremental base9639755855e89bb64c806f524917b887027d8dbd; combined published basee1fdb2ceb0cfe27144a00312c36657f25f26fc82. Exact committed IDs and binary hashes accompany handoff. Supersedes live9's source-readiness claim at the transport boundary; independent review still required. No live inference/credential reads/dispatch/install/application edits/global configuration/replay/push.

## Specific correction

Astra's actual-child absent-socket reproduction was valid: `resources/spec-kit/agent-invocation/scripts/invoke.ts` sanitized transport failures without retaining ENOENT or response facts. The script now retains original exception message/stack/code, HTTP status when available and a bounded base64 response prefix **before** throwing its fixed transport error. Disconnected responses explicitly reject rather than leaving the client pending. Already host-classified errors retain their validated `native/<origin>/failure.json` reference and are not replaced by bridge artifacts. Unclassified HTTP errors, including a native classification without a valid host reference, retain bridge-local facts.

Trusted `remote-native.ts` and `development-native.ts` create mode0700 `<invocation-home>/bridge-diagnostics` and supply `WORKFLOW_BRIDGE_DIAGNOSTICS` through their engine launch environment, not graph inputs, CLI arguments, payloads or model-visible tools. No new transport/service/import dependency for the self-contained installed Spec Kit package. Scope/dispatch/current-authorization/frozen-context/Git/review behavior unchanged.

Artifacts use exclusive mode0600 create-only slots `failure-0.json` through `failure-63.json`: max64 files per parent invocation, no overwrite on concurrent calls, at most64 attempted file opens. Message/stack/code each limited4000 bytes, response prefix8000 bytes before base64. JSON worst-case remains under~84KB/file (three maximally escaped4KB strings plus response); total below5.4MB and existing8MB/file,24MB total,1024-entry outer evidence bounds remain authoritative. Exhausted slots or write failure return sanitized transport error **without** claiming a private ref. No unbounded response-part queue after prefix bound. Successful responses have no new artifact. Missing transport environment still fails fixed setup validation before attempting a connection.

Compact public errors carry only `failed (transport); reconcile without replay; private evidence: bridge-diagnostics/failure-N.json`. Arbitrary socket paths, responses, exception messages and synthetic secrets are absent from child stderr/stdout. References are invocation-home-relative, not evidence that upload succeeded. Existing `retainRemoteEvidence` discovers the new ordinary private subtree and immutable chunk/readback manifest records it unchanged; no uploader/artifact service changes. Parent reads exact retained manifest/files/chunks privately, compares bytes/digests and correlates existing execution. If retention fails, do not claim remote availability. Attempted child/session fencing, quiescence and no-replay rules from live9 unchanged.

## Actual tests/checks

`test/bridge-diagnostics.test.ts` runs the **actual invoke.ts subprocess** against absent socket, malformed HTTP200 body, unclassified HTTP503 body, oversized response and disconnected response. It asserts ENOENT/status/response/cause survive privately, mode0600/bounded file size, compact correlation ref and no synthetic credential text in public outputs. Tests also prove write failure advertises no ref, and all five artifacts roundtrip byte-for-byte through production `retainRemoteEvidence` chunk upload/readback using controlled private-storage seam. Existing host-classified native bridge test still verifies original host ref/nonleakage; actual process/capture/host failure tests and success/quiescence/Git regressions remain.

```sh
SPECKIT_CLI=/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/worktrees/gh-agentic-workflows-pinned-launcher/.github/qrspi-spec-kit/.venv/bin/specify \
vd-disposable run node --experimental-strip-types --test \
 packages/workflow-runtime/test/{bridge-diagnostics,native-failure,agent-invocation,remote-native,remote-runtime,remote-captures,git-submission}.test.ts
pnpm --store-dir /var/tmp/vibe-kanban/worktrees/.pnpm-store/v11 --cache-dir /home/vkuser/.cache/pnpm run lint
pnpm --store-dir /var/tmp/vibe-kanban/worktrees/.pnpm-store/v11 --cache-dir /home/vkuser/.cache/pnpm run check:runtime
```

Focused aggregate **46 passed/0 failed/0 skipped**, including installed pinned Spec Kit invocation with deterministic loopback provider (not live inference). `/tmp/remote25-live10-focused.log`; focused bridge `/tmp/remote25-live10-bridge.log`. Final lint/type/whitespace status accompanies exact commit handoff. Owned fixtures cleaned through vd-disposable/finally. No install or sibling node dependency reuse; only explicitly requested pinned CLI executable.

Historical49957716435 remains unknown: old retained engine/session data lacks original bridge/process cause. This correction cannot retroactively recover it or prove an HTTP520/auth/Documents diagnosis. Parent alone independently reviews/publishes/integrates/pushes this exact combined source, repins existing immutable receiver/runtime and configures/dispatches authorized future linked attempts. Renewed authority is parent-owned, not worker dispatch authority; old records remain immutable and uncertain effects require same-handle reconciliation. Source approval is not successful contribution; consolidation stays deferred.
