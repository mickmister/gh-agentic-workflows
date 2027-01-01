# M3a: native typed workflow middleware

This increment is native TanStack only. `workflowAgents` in `agents.ts` uses the
installed `createMiddleware().server` context extension; it does not introduce a
workflow engine, assignment mechanism or shadow control-flow DSL. The parent
remains planner/reviewer; Spec Kit is the bootstrap scheduler, not the product API.

```ts
const middleware = workflowAgents({
  implementer: {
    input: z.strictObject({ plan: z.string() }),
    output: z.strictObject({ candidate: z.string() }),
    prompt: ({ plan }: { plan: string }) => plan,
    harness: () => defineHarness({ /* ordinary native role configuration */ }),
  },
}, host);

const workflow = createWorkflow({ id: 'change', version: 'v1' })
  .middleware([middleware])
  .handler(async ctx => {
    const change = await ctx.agents.implementer.run('edit', { plan: '...' });
    await ctx.step('checks', () => check(change.candidate));
    await ctx.waitForEvent('review-requested', { id: 'review-gate' });
    return change;
  });
```

The snippet assumes application imports and `host`/`check` bindings. See
`compile.ts` for the complete compile-only fixture: model and native editing
permissions via `opencodeText`, prompts and workflow tools via `defineHarness`
and `toolDefinition`, skills via `fileSkill` on `defineSandbox`, and sandbox
middleware via `withSandbox`. Neither example is a worker launcher. Do not run
`src/development-pilot/develop.example.ts`.

## Boundaries and semantics

- Catalogs are reusable configuration. Each workflow evaluation has its own lazy
  role session promises. An unused role never constructs its harness or opens a
  session. Completed step replay never opens an agent. One role's sequential
  segments share its session within an evaluation. Concurrent live segments for
  one role are rejected; normal TypeScript loops and independent roles remain
  available. Stable, unique step IDs are the author's responsibility.
- Input and output schemas infer the public `run` input/result types. Inputs,
  fresh responses **and replayed output values** are parsed at runtime. A native
  completed turn with a structured result is required. `undefined` is explicitly
  rejected before parsing and journaling, and missing replay values are rejected
  before parsing too. Defaults, optional schemas and catch handlers cannot supply
  a response where none exists. The native journal stores the raw structured value
  so replay does not apply transforms to already transformed output. Final text, including
  the word “approved”, is never evidence. Cancellation forwards to the operation;
  signal checks prevent accepting an aborted step result.
- `reviewTogether` combines typed reviews sequentially, requires at least one,
  rejects inconsistent approvals and mismatched candidates, and propagates a
  decline. It reports evidence, not human/methodology approval. Candidate strings
  must be bound to immutable changes by the caller; this helper cannot verify Git.
- Record the main outcome separately from later interviews. This increment does
  not implement interviews or treat environment feedback as a work verdict.
- Host creation/closure, permissions, sandbox cleanup, credentials and actual
  side-effect idempotency remain worker responsibilities. Thread IDs encode the
  run and role as a JSON tuple. The middleware does not establish native session
  continuity or exactly-once effects after a crash. A replayed step is skipped;
  a partially completed step may need reconciliation before retry.

## Qualification (local, offline)

From `experiments/remote-composition-protocol`, using installed dependencies and
no package scripts:

```sh
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/tsx --test src/typed-authoring/agents.test.ts
```

Typecheck passes, including positive inference and negative `@ts-expect-error`
fixtures for unknown roles, missing/wrong inputs and wrong output assignment.
The four tests pass. They use the real installed TanStack workflow runtime,
in-memory execution store, middleware, journal and signal replay. Only Harness
open/send/operation is an explicitly instrumented offline double. A fresh workflow
load after a wait proves completed segments initialize zero agents; initial
execution proves unused roles initialize zero and two segments reuse one session.
Other cases reject text-only, invalid-schema and cancelled results, and exercise
composite-review evidence failures. A regression uses an approving-default schema
that demonstrably accepts `undefined`: neither a completed text-only turn nor a
missing native journal result reaches its parser or produces a main decision.
The replay case seeds the absent value using a real native step, then reloads the
workflow; it asserts zero harness construction, opens and sends on replay.
No model, network, credentials or containers
are used. This is not a durable Postgres or live adapter qualification.

Raw command/exit evidence is private under
`/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/.workflow-evidence/task-0r5z/wave3/repair-m3a`.
The original increment's evidence remains separately under `wave3/m3a`.
Repair validation runs typecheck and focused tests as separate installed commands,
plus root padding lint on changed files only.

## M3b followup / remaining qualification limits

Qualify a real host and authorized adapter separately: structured output support
is adapter-dependent (do not silently fall back to text). The existing
`agent-transport/qualification.ts` documents OpenCode session/bridge limitations;
this middleware does not claim to solve them. M3b should bind candidate identity,
workspace isolation/read-only review policies, native session continuity, worker
resource ownership, abort races and recovery/reconciliation across process loss.
M3b typed host receipts must be the authority boundary: bind each receipt to the
trusted operation/session, role/tool and exact candidate, validate completion and
reject missing/duplicate/mismatched submissions. That authority is independent of
final text or schema defaults; M3a structured validation is not a host receipt or
methodology approval. Defaults on present payloads remain schema behavior, not
proof that a reviewer submitted every decision field.
Test other invalid journal values and persistence-backed restart as well. Live model
runs and submission-tool authority binding require explicit parent scope; no
textual fake approvals or transport substitution should be introduced. There are
no R2, UI, package, lockfile or hosted-document changes in this increment.
