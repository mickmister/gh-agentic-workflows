# Review requests

## Padding lint

The root [`.oxlintrc.json`](.oxlintrc.json) owns the TypeScript padding policy and
exclusions. Install the pinned root tools with `pnpm install --frozen-lockfile
--ignore-scripts`. Existing Vite+ correctness and type checks still apply.

- `pnpm run lint:unstaged` checks tracked unstaged changes and untracked source files.
- `pnpm run lint:unstaged --fix` fixes those files; review the diff before staging.
- `pnpm run lint:range HEAD` selects files changed by one commit.
- `pnpm run lint:range main...HEAD` selects files changed since the merge base.
- `pnpm run lint:padding:all` checks the full maintained scope, as CI does.

Range checks inspect selected files' **current worktree contents**, not historical
or staged contents. Commands resolve their own worktree root and never stage files.
Use the configuration for rules and exclusions; preserve vendored/generated output
and retained `.workflow-evidence` captures or source snapshots.

## Execution and reviews

Spec Kit is the only supported execution engine. Use its pinned Pi integration
and shared workspace capabilities. Do not add backend selectors, transport
fallbacks or parallel legacy execution implementations.

Read and follow [create-review-request](.agents/skills/create-review-request/SKILL.md)
when creating, publishing, reading or updating a review request, or whenever a
task-related human clarification, scope/run/route/setup decision or approval is
needed. Route all such questions through focused hosted review requests and share
full immutable-revision UI links at the end of the response, after the explanation
and status, so they remain prominent at the bottom of the chat feed. When sharing
multiple review requests, group their links in that final section and put no
additional commentary after them. Workers return uncertainties to their parent
unless explicitly delegated packet authoring; the parent manages authority.

The selected workflow methodology owns routes, artifact state and approvals.
QRSPI names one specific methodology, not the shared runtime or arbitrary workflows.
Spec Kit owns execution; hosted review/UI work is adapter, transport and evidence
projection only, never an independent source of gates, approvals or transitions.

After committing task-related source, workflow or guidance changes, publish or
legitimately amend a focused hosted review request referencing the exact committed
code before handoff; follow the skill's immutable compare and history rules.
Publication adds no blanket commit gate beyond QRSPI and grants no permission to
commit or push. Distinguish committed evidence from proposed uncommitted edits.

## Code-grounded planning and review

Ground plans, documents and decision forms in the relevant repository code. Cite
actual file paths and symbols, and include small existing-code excerpts when they
help explain a decision. Explain the current mechanism, why it needs to change,
and the expected effect of each proposed change. Label proposed code or syntax
as proposed; do not present it as implemented or supported. Use several small
blocks across files when useful, not a source dump for every discussion.

For example, `agent-workflows/qrspi/development.yml` currently dispatches:

```yaml
- id: implement
  type: prompt
  prompt: development:implementer
  integration: pi
```

This names an existing host-recognized prompt, not an arbitrary role resource.
The control bridge in `agent-workflows/qrspi/helpers/development-run.ts` routes allocation:

```ts
if (args.operation === "allocate") return development.allocate(args.role as DevelopmentRole, args.model);
```

A proposal to use deployment-owned prompts must explain how that dispatch changes
and what runtime support it needs. Adding a prompt file alone does not change it.
The new `agent-workflows/development/roles/planner.md` is a deployment-owned example only;
it is not wired into this graph and does not add a host role or runtime default.

Keep each decision form independently understandable. Put decision-relevant
mechanisms and excerpts inside the relevant question or choice descriptions,
including alternatives and effects. Links and companion documents are evidence,
not substitutes for that context. Keep reviewed revision pins exact and distinguish
current, committed evidence from proposed uncommitted edits.

## Orchestration role boundary

Only trusted parent/runner-designated orchestrators may spawn agents, delegate via
subagent/task tools, or dispatch workflows. Ordinary implementers, reviewers,
researchers and packet authors relay these requests to their parent; no recursive
delegation, including through shell/CLI, unless explicitly assigned orchestration
scope. Packet authoring alone grants no orchestration authority. Ordinary test/build
subprocesses are not agent spawning. This rule does not decide QRSPI approvals.
The future host must enforce scoped capabilities and role-specific tool surfaces,
including disabling worker delegation tools; prose alone is not enforcement.

All new first-party CLI/MCP/Actions orchestration, including bootstrap, auth and
storage, must be TypeScript with no hidden Python dependency or fallback. Existing
legacy Python is not yet migrated; native published tools retain their ownership.

## Evidence-based workflow assessment

When analyzing a workflow run's success, download and inspect available native
orchestrator/worker transcripts, session records, performance/usage counters and
OTel payloads. A green Actions result or settled engine step alone is insufficient.
Report missing/inaccessible evidence explicitly, including absent parent/child
links or instrumentation; do not invent sessions, spans, costs or clean reviews.
Use read-only inspection for existing runs rather than replaying model work.
Raw transcripts and telemetry stay private; publish compact findings and exact
references, never payloads or credentials in Documents or Actions artifacts.

Normal QRSPI continuation must work through review submissions and GitHub Actions
without an external monitoring agent. The process workflow owns automatic pinned
checkpoint verification and native/execution evidence assessment (`assess-run.ts`),
including compact remote findings and the next-review notification. Reuse those
reports; do not create a per-run monitoring/publication script. Shared design docs
need reconciliation when implementation or guidance changes, not a new manual
publication ceremony for each routine user answer. Assessment is evidence only,
never methodology approval or authority to replay uncertain effects.

Prefer Zero Framework Cognition for discussion: let the designated agent choose
useful document names, document/form structure, questions and next conversational
work within QRSPI's authority. Keep the host focused on mechanical I/O, immutable
pins, authentication, capabilities and execution bounds. Preserve QRSPI's own
canonical artifact/route contracts rather than replacing them with host-invented
conversation templates or another workflow engine.
