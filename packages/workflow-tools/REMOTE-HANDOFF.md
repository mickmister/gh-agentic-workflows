# Remote-only increment 1 handoff

Owner: task-16a.12.7.25 and linked task-16a.16. Base: `48abe1ddc0e86bce85c1599cee5dedf1dc97aac4`. Candidate needs independent and parent review; no whole-feature acceptance is claimed.

## Implemented and connected

- Source-owned story/API specification: `REMOTE-STORIES.md`.
- `src/remote-contract.ts`: strict separate remote record, immutable deployment/runtime/definition/resource/source specification, logical thread and causal/goal/process/checkpoint provenance; Web Crypto digest and read integrity checks. Canonical existing receipt/schema/local candidate are unchanged.
- `src/remote-services.ts`: six canonical Devframe service handlers, current-host grant checks on reads and retries, create-only admission, CAS-owned explicit known-unsent transition, no replay of attempted effects, trusted thread context and authoritative paginated thread discovery contract.
- `src/remote-github.ts`: production fixed-origin GitHub REST adapter with private App user token, current user/installation/role verification, scoped managed catalog at exact commit, declared closure reads, source/runtime resolution and receiving branch verification before dispatch. Per-invocation host lifetime is enforced. Generic catalog execution fails explicitly until qualified; development has the concrete input adapter.
- Exported `./remote`, `./remote-contract`, `./remote-github` package entries. No new dependency or lock change. No operational nugs modification.
- `test/remote-github.test.ts` connects genuine canonical `invoke` -> remote admission -> production REST adapter -> controlled conditional store/REST effects. `test/remote-services.test.ts` also uses actual MCP SDK/Devframe handshake/list/read and browser-platform esbuild compilation of both production remote entries. The narrow unused Devframe cache import exception uses the same approach as the existing extension, with final unresolved-import audit, not a shim.

## Checks

- Exact frozen-lock installation: `pnpm install --frozen-lockfile --ignore-scripts` (repository-local; no global installation, lock unchanged).
- Focused remote suite: **10/10 pass** on final candidate (including connected canonical/REST adapter and actual browser bundle proofs).
- Package `check:tsc`, package `check`, package `build`: pass.
- Root `pnpm run check`: pass (lint, tools type-aware check, runtime type-aware check, v2 type-aware check).
- Full package suite first run: **98 pass, 1 fail, 1 skip / 100**. Failure: `test/local-host.test.ts:186`, existing local-host real-crash retained-native-run assertion, manifest says engine output/native completion missing. Isolated repeat reproduces. No base-run comparison yet, so do not label definitively pre-existing regression-free.
- Root runtime suite: **293 pass, 23 fail, 8 skip / 324**. Many explicit failures: missing `toolchains/spec-kit/.venv/bin/specify` in this worktree/native copied fixtures. Other assertions fail downstream; not all individually diagnosed. Do not claim suite success.
- Controlled fixture effects are not live GitHub, S3 atomicity, authenticated Kody, deployed extension, physical-device, real Actions or native goal acceptance.

## Next connected increment (not implemented here)

1. Implement qualified private S3 conditional remote record adapter with bounded authoritative discovery under the selected connection scope; no check-before-PUT, retrying uncertain write, best-effort-only thread index, or raw global bucket scan. Verify actual provider semantics separately. Add retention/effect observation mutation API without weakening immutable spec, authorization or attempt fences.
2. Wire extension approved origin -> exactly one GitHub App user connection/deployment/execution S3 scope, standing scoped grant and runtime nugs discovery. Current origin/browser service still points at the old broker; these exported modules do not secretly change that. Attach logical thread from trusted UI and agent contexts.
3. Add separate remote Actions entry and minimal storage bootstrap loading exact record/specDigest first; validate actor/receiving ref/SHA/current grants and fenced claim before native Spec Kit execution. Adapt development-native/workflow-profile assumptions explicitly; never pass this record into old whole-profile runner. Retention must use admitted settings. Stdio composition remains explicitly unqualified in existing MCP module; implement genuine stdio entry rather than silently using local host.
4. Thread persistence/import + Pi Web activity UI and explicit response action contract across every persistence/event/wake consumer. Save-only does not continue, default resumes exact process/checkpoint, alternate starts only alternate. Stable response/action excludes document membership snapshots; separate process/checkpoint/goal-generation effect admission is still required.
5. Native fresh short goal reconciliation at verified delivery, retained qualified outcome + authoritative wake in crash-safe order, graph revision/node-generation/current-grant fence, independent actual-integrated-tree evidence/source vector and bounded due discovery. No TS/browser semantic scheduler. Prove A/B/C/D, human-wait sibling, diagnostics-active/failing vs missing mandatory evidence, stale/duplicate/missed wake/fresh-instance ordering.
6. Diagnostics: exact originating-session interview unavailable unless qualified, sealed verdict/tool denial, expected exact producer/export receipt/private object coverage, cancellation/partial handling, no critical-path gate or infinite analyst chain. Notifications remain mock-only.

No UI changed; screenshots/video are therefore not produced. UI worktree remains untouched. No workflow/model dispatch, release, push, merge, live settings/secret mutation, Beads mutation or shared publication performed. Parent owns review-request publication/coordination and integration after independent review.
