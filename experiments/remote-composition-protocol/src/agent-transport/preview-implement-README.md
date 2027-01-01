# Parent-only offline Claude SDK implementation submission

`messages-native-implement` reuses the owned
HTTPS receiver, public Varlock 1.26.0 strict loopback x-api-key substitution, separate
verified TLS trust legs and pinned standalone `/opt/claude/claude` 2.1.237 guard.
It launches installed public Claude Agent SDK through `createPreviewAgents.implement`
and the existing in-process preview MCP server, not a replacement submission API.
No worker launches a native agent or Docker. No reserved product task is used.

## Fixed operation and proof

One fresh UUID (constant implementSession) is supplied as SDK sessionId/start:new;
there is no resume or retry. Original run, operation, role, session, candidate:null
and Changes envelope must pass the existing preview boundary. Repository/base/commit
identifiers are synthetic: they do NOT represent Git objects or qualify Git delivery.
The fixture makes no commits and touches no product file. Edit is deliberately
deferred: this increment prioritizes the actual SDK/MCP submission path. No shell,
Edit, Read, arbitrary tools, delegation, real credentials or external providers.

Only mcp__preview__submit_implementation is advertised. canUseTool permits only
that exact name and fixed envelope; native tools are disabled. SDK uses explicit
standalone executable, fixed model/system prompt, bare, strict MCP, empty settings
sources, minimal allowlisted environment and isolated persisted session state.
Persistence is required by createPreviewAgents and is confined to disposable HOME.
Reviewer admission uses an unused adapter binding; its host always throws and no
review/interview is dispatched. No OpenCode executable is launched.

The fixture requires two ordered POST /v1/messages?beta=true requests, stream:true,
synthetic auth and exactly the preview submission tool. First user message has only
role/content and exactly two ordered blocks: the pinned currentDate system reminder
with only type/text, then the exact createPreviewAgents trusted prompt with only
type/text/cache_control:{type:'ephemeral'}. The reminder uses the shared
`nativeReminderContract` from preview-varlock-native-contract.ts: anchored wording,
permitted whitespace/optional date period, and the current UTC date at validation.
Missing, altered, stale, extra-key or cached reminders are rejected.

It returns fixed tool_use/input. Second request must have independently reconstructed
first user history: identical validated reminder bytes, then the fixed prompt with
only its cache_control removed. No generic cache stripping or reminder normalization.
An otherwise valid but differently formatted reminder in turn two is rejected.
The exact assistant tool call and one matching tool_result follow; result content
is exactly [{type:'text',text:'accepted pending successful turn'}], with ephemeral
cache and no extra keys. Different shape fails closed, never substring-matched or
retried.

After independent review `6465f748`, the parent ran the reviewed source without
diagnostic changes. Standard TLS and the no-tools baseline passed in separate
containers. In a third container, Claude Code 2.1.237 submitted the expected
synthetic Changes in the original session. Varlock matched both requests.
The receiver accepted the reminder, prompt, tool call and acknowledgement.
The native turn completed with the expected reply. The parent confirmed removal
of all three containers.

Second arrival must follow first response emission; overlap in either completion
order and duplicates poison the run. Qualification additionally requires one public
summary req=2 matched=2 blocked=0, verified child binding, original session init,
exact Changes, successful native terminal with exact fixed reply, clean child exit.
Returned implementProof contains count/booleans; implementStages contains fixed
sessionObserved/terminalSuccess/changesExact/qualified booleans. Raw errors, prompts,
paths, commands, native output and acknowledgement contents are not returned.
Hints are not causal proof. SDK exceptions are suppressed; parent sees stage flags.

## Parent rerun after independent review

Use the full external network-none prebuilt-container prerequisites in
../task-workspace/preview-varlock-messages-README.md: no host HOME/config/credentials,
sockets or writable product checkout; read-only code plus installed deps; fresh
writable tmpfs HOME/state; whole-container timeout/reaping. Markers are refusal
guards, not isolation. Include installed tsx (the guarded child resolves its loader
absolutely), Node, OpenSSL, public Varlock and standalone Claude in the image.
From the experiment directory INSIDE that already-created isolated container:

```sh
env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp/empty-parent-home \
  PREVIEW_VARLOCK_NATIVE=parent-network-none \
  node --import tsx/esm --input-type=module --eval '
import { probePreviewVarlock } from "./src/task-workspace/preview-varlock.ts";
probePreviewVarlock("/opt/varlock/bin/cli.js", "messages-native-implement")
  .then(result => console.log(JSON.stringify(result)));
' > /private-evidence/implement.json 2> /private-evidence/implement.stderr
```

Parent creates empty home/evidence dirs beforehand and uses only verified CLI path.
Use the ESM source invocation above with installed tsx. The implementation lane
loads ESM-only adapters; do not replace it with CommonJS `tsx --eval`. Existing
no-tools and Read `tsx --eval` commands remain supported: the shared Varlock entry
has no runtime implementation imports until implementation-mode container admission.
Import-only regressions exercise both invocation forms without running the probe.
A compiled distribution must also ship the
preview-implement-child.ts entry and its imports at the expected relative path.
Run standard TLS/no-tools baselines in separate fresh containers first. Cleanup
removes fixture and session HOME in finally; parent owns descendant/container reaping.
Twenty-second command supervision is bootstrap-only, not a product runtime limit.

`runImplementTurn` requires an explicitly injected query, including at runtime;
missing or non-function queries throw before environment capture or agent admission.
It has no real-SDK default or fallback. Only `preview-implement-child.ts` dynamically
selects the public SDK query, after `requireNativeContainer()` succeeds. This guard
is not external isolation proof. Injecting the real SDK elsewhere is not supported.

Controlled tests use actual public MCP registration/client and createPreviewAgents
with injected in-memory SDK streams (not native execution); reject wrong binding,
session, duplicates, missing submission and terminal failure. Receiver tests check
SSE envelope, exact ack/history, overlap and complete safe projection. Independent
review must inspect the complete entry → Varlock → child → public SDK → implement
→ MCP → terminal path. This test does not exercise session recovery, file edits,
live model access or real Git delivery.
