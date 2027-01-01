# Packet-only plan review (0.1.0)

`plan-review` accepts `{packet: string}` via the remote catalog. The parent must
supply immutable plan/context excerpts and exact repository commit/path or resource
references inside that string. Sessions cannot inspect repositories. Packet content
is evidence, not a delegation or capability grant.

The pinned Spec Kit definition `workflow.yml` runs critique, reconciliation with
independently understandable discussion-form questions, then independent final
critique in three fresh Pi origins. It chains the exact packet and backward
`steps.<id>.output.result` / `.text` references only. Text is commentary; each turn
must explicitly seal its schema-valid authored payload with `agent_result_submit`.
Missing, foreign or inconsistent seals fail closed, never fall back to final JSON.

The private remote receipt exposes `result.managedReview` (`ManagedReview` in
`packages/workflow-runtime/src/managed-review.ts`): exact packet and per-turn input
payload, authored result, commentary text, invocation/origin, prompt/schema reference,
durable receipt, admitted resource pins/hashes, completion prefix provenance,
evidence and complete/partial status. Overflow is not a complete
inline review. Failed runs retain private native evidence rather than fabricate
missing results. Raw sessions and telemetry must not be published.

Reader policy is empty. No source access, target writes, commits, publication,
workflow dispatch or delegation is needed or authorized during this workflow.
Runtime result submission remains separate from task effects. There are no local
step/source/byte-count/deadline workload quotas. Existing finite upstream transport,
provider context/output, OS and memory constraints still apply, as does enclosing
execution cancellation. Private evidence retention does not imply it fits a model's
context or an inline projection. In particular, the pinned shell bridge can fail
with OS `E2BIG` when a large prior result is expanded into a subsequent turn's
environment. Such a run fails honestly; this workflow does not add a transport
fallback or a new size quota. A complete large final result needs no subsequent
expansion and remains available in the typed receipt.

## Regression selection

The actual pinned, synthetic-inference scenarios are in
`packages/workflow-runtime/test/plan-review-native.test.ts`. Select that file
explicitly alongside `remote-native.test.ts`; a test-name pattern alone cannot
select files absent from the check vector. All its scenarios match
`managed-research`:

```sh
node --experimental-strip-types --test --test-name-pattern=managed-research packages/workflow-runtime/test/plan-review-native.test.ts
```

Tests never import other test modules. Scenarios include three distinct sealed
sessions, packet/backward result/text propagation, a complete large final output,
missing/foreign/malformed/earlier-turn seals, actor/schema/prefix changes and
valid/invalid overflow evidence. An actual pinned producer case seals a valid
result before it emits more than 128000 UTF-8 commentary bytes. It checks the
complete private text, preserved result and receipt, provenance and later chaining
without changing retained records. Separate injected projections exercise targeted
consumer checks. On failure private loopback evidence stays in the printed
temporary directory. Commentary is optional and can be empty after submission.
A clean native finish and a matching valid durable seal remain required.

## Parent activation (not performed by this implementation)

The parent owns live MCP configuration and qualification. Pin the delivered catalog,
definition, all roles/policy/schema resources and runtime at the exact delivered Git
revision; do not reuse historical approvals. Admit `plan-review` with native-read,
agent-invoke only and **no sources**. Supply the inspected excerpts explicitly.
Inspect canonical native sessions, three distinct origins, matching explicit
per-turn submissions/receipts, exact packet propagation and authored outputs,
cancellation/storage summary and independent implementation checks/review/delivery.
Same-run development reviewer reuse is unrelated to these three fresh reader roles.
A green engine/Actions exit or `deliveryVerified` engine metadata is not product
acceptance, human approval, or permission to activate. No previous failed run is
replayed or changed by this definition. Workflow authoring services are separate.
