# Shared agent tools

The maintained entry is `workflow-operation-cli.ts` or the newline-stdio MCP
server `workflow-mcp.ts`. Both use the existing Request/Runs contract. Browser
Pi exposes the same operation envelopes through `workflow_operation` in codemode.
Native YAML owns sequencing, evaluator configuration, loops and acceptance.

## Actions host

Configure a trusted private JSON file, not an agent-controlled tool argument:

```json
{
  "runtime": "github-actions",
  "repository": "mickmister/gh-agentic-workflows",
  "ref": "vk/46e5-vd-multi-instanc",
  "workspace": {"handle": "YOUR_WORKSPACE", "ref": "YOUR_STORED_WORKSPACE_REF"},
  "context": {"schema_version": 2, "workspace": "YOUR_WORKSPACE", "workspace_ref": "YOUR_STORED_WORKSPACE_REF", "engagement": "YOUR_ENGAGEMENT"},
  "allowSourceEffects": false
}
```

Use the existing authenticated `gh` credential on a local host or an explicitly
bound GH_TOKEN/GITHUB_TOKEN. No credentials are placed in request JSON.

```sh
node --experimental-strip-types .github/qrspi-hosted/workflow-operation-cli.ts \
  --state-dir /absolute/private/workflow-state --config /absolute/trusted-host.json < operation.json
node --experimental-strip-types .github/qrspi-hosted/workflow-mcp.ts \
  --state-dir /absolute/private/workflow-state --config /absolute/trusted-host.json
```

Start discovery with `{"schemaVersion":1,"operationId":"discover","operation":"list"}`.
It returns the exact engine commit, YAML references, input schemas, capabilities
and available transports. `describe` accepts a `workflow` pin; the older `name`
operation description remains supported. `validate` takes the complete Request.
`run` takes that Request and `runtime:"github-actions"`. Retain the returned
64-character run ID. `status`, `inspect`, `evidence`, `cancel` and `wait` use it;
wait also takes `timeoutSeconds`. A timeout stops observation, not execution.

The host saves intent before POST. A lost acknowledgement remains uncertain;
identical requests reuse their handle and changed input conflicts. Status uses
the request identity and exact engine to correlate one provider run, never another
POST. The common Actions concurrency group and private admission fence prevent
an admitted request from being replayed. This is not distributed exactly-once or
atomic S3 CAS. Keep the state directory durable across CLI restarts.

## One Actions entry, several native workflows

`.github/workflows/workflow-process.yml` supports dispatch and workflow_call.
Every request uses the same bootstrap and pinned YAML/resource loader. The graph's
`x-host` declaration supplies its workflow-owned binding module, input JSON schema
and required capabilities. The common launcher has no graph-ID or role scheduler.
The initial catalog contains development, exact-candidate review, and command-only
review publication. Adding a graph with existing capabilities does not require a
new Actions workflow. New host capabilities require implementation and checks.

Review inputs are `assignment` (standalone task/criteria/member/thread/process),
`source` (exact repository/member/candidate commit), and exact ancestor `baseCommit`.
No source publication or delivery is allowed. The selected review graph owns
evaluator policy. Transport completion and accepted/rejected methodology results
are separate; a rejected review can complete successfully and publish findings.
Development keeps its existing assignment and configured source-delivery authority.

Compact outcome and report links are exposed as exact run-bound check observations.
Raw native/command/OTLP evidence stays in private S3. `evidence` returns the retained
observation and locator, not arbitrary raw private payloads. Missing report or
analysis coverage stays explicit. Initial review and subsequent analysis are owned
by the workflow binding. The graph's six-hour job deadline includes finalization.

## Review publication without a publisher script

The first-party reviews extension and native SDD human-checkpoint graphs use
this same Actions entry and publisher. See [hosted SDD reviews](sdd-hosted-reviews.md).

`review-publication-cli.ts TRUSTED_CONFIG.json < PACKET.json` and the MCP tool
`publish_review_request` compose the existing production Documents/review publisher.
The trusted configuration has `root`, `protocolRoot`, `workspace`, and `seed`.
For MCP, place it under `review` in the host configuration. The protocol checkout
must be the explicitly pinned production version with its locked dependencies.
Published `@mickmister/nugs` remains the operational CLI, never a source-built fork.

The packet has `request` (existing review metadata), `members`, and optional
`previous` (the observed request pin). Each member has `id`, `label`, `kind`,
`resource`, `text`, optional observed `previous` member pin and document `baseline`.
A form additionally has `bead_id` and `form_id`. The tool validates forms, publishes
members, fills the manifest pins, uses the existing publisher, verifies readback,
and returns the immutable UI link. Partial publication is not an atomic transaction.
Keep the same resources/request identity when reconciling uncertain effects.
Answered requests require a linked follow-up; existing pins and answers remain.

Browser `publish_review_request` selects the catalog's declared publication tool
binding and starts that native command-only graph through the same Actions entry.
It returns a durable run handle promptly. Read status for its exact review link.
This current Git-v1/v2 path does not silently cut over to native-v3 document storage.
The separate native-v3 core, viewer and operational distribution retain their own
explicit migration gates.

## Repair budget

Development permits six candidate cycles per repair round, three rounds total
(initial plus two destination-integration rounds): at most eighteen candidate
cycles, within the existing outer deadline. Historical four-per-round evidence
and progress remain inspectable. Review-only is one exact-candidate pass.
