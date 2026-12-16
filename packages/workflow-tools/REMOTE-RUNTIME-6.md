# Runtime 6 — authenticated attachment-to-receiver bridge

Runtime-5's account receiver incorrectly expected `workspace_ref` in published nugs discovery. That field does not exist: it is a local registry attachment identity. This correction does not invent a remote registry, change namespaces, copy records, or redispatch attempted work.

## Delivered ABI and trust order

Startup remains runtime-5's contextual stdio v2 / receiver v3. The same shared connection, credential selector, AWS environment mapping, dispatch inputs and canonical account layout remain unchanged. `workspace_ref` in dispatch is explicitly an **untrusted lookup hint**, never evidence from discovery.

New contextual admissions carry optional immutable `specification.workspaceBinding`:

```text
{ workspaceRef: "ws-<32 hex>", engagement: "...",
  manifestVersion: "<40-hex blob>", manifestCommit: "<40-hex documents commit>" }
```

The MCP obtains these from the actual published CLI's attached context and versioned document read, not tool arguments. They are covered by `specDigest`. Record validation requires witness workspaceRef/engagement equal retained account scope. No change to execution ID or storage prefix calculation occurs.

The receiver proceeds in this order:

1. Published `workspace discover` enumerates only trusted configured stores from an unattached staging directory; it requires exactly one valid matching workspace, no truncated page, no ambiguity. It returns real engagement, manifestVersion, manifestCommit and manifest, **not** workspaceRef. The target label is only local configuration, not cross-machine identity.
2. Verify engagement, parse the local-reference hint, bind authenticated manifest repositories/branches to standing trusted execution/check grants. Select exactly one account namespace using existing canonical layout, numeric actual provider actor, and the hint. This is a bounded candidate read, not authority and not a bucket scan.
3. Read/validate the selected immutable record: ID, spec digest, workspace, actor, exact account scope, and witness consistency. When present, the admitted witness must match authenticated discovered manifest blob **and** documents commit. Require admitted source members/repositories/branches fit the authenticated manifest binding. A foreign hinted reference cannot produce permission to execute a different record.
4. Re-discover and revalidate unchanged authenticated manifest identity/effect binding; verify current GitHub numeric user, roles/effect permissions and exact actual receiving repository/ref/SHA/workflow/run/actor/attempt. Only then CAS claim. Repeat at active effect fences.

This is not circular trust: the hint merely addresses a candidate; the durable private record's validated identity/specification, independently authenticated store observation, current standing grants and independently fetched provider/user facts must all agree **before** claim/checkout. Possessing or changing a hint does not supply any of those authorities.

The discoverable identity is content-addressed documents history, not a globally unique physical endpoint: a byte-identical replica of the exact admitted Git commit is intentionally equivalent. A different configured store with unrelated documents history (even the same workspace/engagement/source mapping) cannot satisfy a new witness. No endpoint or private nugs config is added to portable tool input/records. Manifest movement after admission fails closed; the old admitted witness is not rewritten to today's default.

## Continuity and consumer impact

Existing runtime-5 account records have no witness. They remain readable/executable under their **original** accountScope/engagement/workspaceRef/actor/workspace ID and prefix. Their original immutable admitted source vector, current authenticated manifest mapping, standing checks/effect grants and current GitHub/provider checks are still mandatory. They do not retroactively claim a manifest-commit witness. This deliberate legacy policy repairs their unreachable receiver path without migrating namespace, fabricating historical proof, or making another admission. Attempted admissions remain non-redispatchable; claimed/settled effects remain non-replayable. Token bytes/type remain absent from identity. Historical App schemas/IDs/paths are unchanged.

Consumers should accept the additive optional witness via the portable schema and preserve it verbatim. No browser storage-layout migration is required by runtime-6; runtime-5's documented account-aware browser/goal adaptation is still necessary. Local attachment identity remains essential for MCP changed-directory/attachment rejection; do not reinterpret it as globally discoverable identity.

## Evidence

- Production-composition regression uses pinned published nugs 0.1.8, private local bare document store, real contextual reference/document witness, genuine `workflow_run` admission through production account host, token rotation recovering the same attempted admission with one dispatch, and the **real** discovery adapter from a fresh unattached receiver staging directory.
- Controlled AWS SDK storage and GitHub transport reach CAS claim before controlled checkout stop. Foreign engagement, wrong local-reference namespace, ambiguous stores, changed manifest witness, foreign store history and internally mismatched admission witness reject. A second receiving attempt does not reach checkout again.
- Separate legacy account receiver fixture no longer manufactures workspaceRef in discovery; it proves prior no-witness records retain their path.
- Existing actual textual conflict resolution, independent integrated review/revision, corrective second-repository commit, lost ACK and partial publication tests are preserved. Native fixtures retained by `/tmp/remote25-r6-native.log`.
- Dependencies restored once with `pnpm install --frozen-lockfile --ignore-scripts` using the shared pnpm store (`/tmp/remote25-r6-install.log`). No npm install/ci or private npm cache. Runtime source-owned receiver already uses pnpm frozen install; no npm installer in the inspected runtime/agent workflow paths needs a migration as part of this fix. No broad package-manager migration performed.

Final-tree checks (no source/fixture changes after these runs):

- Focused affected remote/Git suite: **31/31**, `/tmp/remote25-r6-focused.log`.
- Workflow-tools package: **104 passed, 1 skipped /105**, `/tmp/remote25-r6-tools.log`.
- Full runtime: **334 passed, 8 skipped /342**, exit **0**, 948250.124922 ms, `/tmp/remote25-r6-runtime.log` and `.exit`.
- Separate pinned native rerun: **2/2**, `/tmp/remote25-r6-native.log`; retained `/tmp/remote-native-6jhnq7` and `/tmp/remote-native-MHyKur`.
- `pnpm run check`: lint and tools/runtime/v2 type-aware checks all pass, `/tmp/remote25-r6-check.log`; `git diff --check` passes.

No live GitHub/S3/Actions/model effects or application trial are claimed. Parent owns browser/goal integration, installed Varlock/OpenCode wiring, independent review, publication and live acceptance.
