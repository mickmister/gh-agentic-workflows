# Offline Read-only native canary (implemented, not natively qualified)

`probePreviewVarlock(cli, 'messages-native-read')` is a distinct parent-only mode.
Parent reports reviewed e267ef7 no-tools success; that does not qualify this mode.
The original `messages-native` no-tools request and one-match gate are unchanged.

This canary creates `preview-read.txt` with fixed synthetic one-line contents in
its disposable fixture cwd, mode 0400. It enables only built-in `Read`, with
`--tools Read --allowedTools Read`; no shell, commands, delegation, MCP servers,
real credentials or host configuration are added. The fixed prompt names only the
fixture basename. The receiver returns exactly one Read call targeting its own
absolute disposable file path. It never accepts a model-selected file path.
Existing bare/system prompt, version 2.1.237, strict MCP, empty settings sources,
disabled persistence, process-local verified TLS and network-none guards remain.
Read-only CLI permissions are not a filesystem sandbox: external disposable
container isolation remains mandatory, with no host secrets/mounts/sockets.

## Separate ordered contract

Both POSTs must use exactly `/v1/messages?beta=true`, synthetic authentication,
streaming true and exactly one advertised tool named Read with an object input
schema and textual description. Description/schema contents are not treated as
proof of capability restriction: actual generated tool input is fixed and exact;
CLI restriction and external container remain mandatory.

First request: pinned current-UTC reminder and exact canary prompt with ephemeral
cache control, using the same strict two-block user-envelope validation as the
native fixture. The fixture emits SSE tool_use with a fixed ID and exact file_path.
Second request: same first user message except content[1] has NO cache_control,
exact assistant tool_use, then one user tool_result for that ID. The result block
has only type, tool_use_id, content and cache_control:{type:'ephemeral'}. Content is
exactly `1` + TAB + `PREVIEW_READ_SYNTHETIC_ONLY`, with no newline and no is_error.
The expected first history is constructed independently from the validated reminder
and fixed prompt; the original request is never mutated or generically stripped.
No extra fields, cache on another block/message, changed path/tool/history, missing
result or reordered history is accepted. The fixture then emits the fixed reply.
The old five-space numbered-arrow hypothesis is rejected.

Parent reports an exploratory exact comparison with pinned 2.1.237 succeeded with
two matched requests and final reply in network-none. This motivates the exact
contract correction, not verification of this source revision. Fresh compiled
parent replay and independent review remain required. Different metadata or
formatting must fail closed; do not accept substrings or arbitrary tool output.

Any rejected request, overlapping out-of-order request, or third request permanently
invalidates this run. Stage is reserved synchronously at request arrival, before
any body await: initial → reading-first → read-emitted → reading-result → complete.
The second arrival is permitted only after the first validated response's end call
has returned. This records receiver emission, not client receipt or independent
filesystem attestation. A second arrival while the first body is pending makes
the stage permanently invalid, regardless of which body finishes first. Pending
handlers cannot restore successful proof; all subsequent requests remain rejected.
Controlled PassThrough regressions cover both completion orders, rejected recovery
attempts and safe projection. The sequential positive exchange remains covered.

Qualification requires exactly two requests, both stages
accepted, final reply, clean process exit/no signal, verified child binding and
exactly one public proxy summary with req=2 matched=2 blocked=0. No retries or
fallback to no-tools qualification occur. Read proof returns bounded request count
and four booleans plus an optional boolean-only second-request snapshot. No paths,
prompts, tool output, history or schema fields
cross the native projection. In-memory history exists only for exact comparison
and is discarded on receiver cleanup. Other native hints retain existing limits.

## Second-request mismatch diagnostics (not acceptance)

Parent reports a network-none native run reached three matched requests: first
accepted, second rejected, no final reply. Its second request had matching auth,
URL/tools and assistant call, but changed first-message history and nonexact result
formatting with ephemeral cache metadata. This is parent-reported evidence, not a
worker replay; the three-request run remains unqualified.

`readProof.secondRequest` snapshots only request number two, even if it is rejected
or overlaps. Later retries cannot overwrite it. All fields are fixed booleans:

- parsed, orderedArrival, authenticationMatches, urlMatches (method plus exact URL),
  toolsMatch, streaming, threeMessages and firstHistoryAvailable;
- firstExact (matches independent expected second-turn history), firstOriginalExact
  (matches original first request), firstCacheChanged (firstExact and not original);
- assistantExact, userRole, oneResultBlock, resultType, resultIdMatches, errorAbsent,
  errorFalse, ephemeralCache (exact single type=ephemeral object), resultExact;
- textString, markerPresent, numberedPrefix, numberedLinePresent,
  exactNumberedText, bareMarkerText, trailingNewline, endsSystemReminder.

Formatting checks use only fixed literals: the synthetic marker, exact `1` + TAB
line prefix, newline and the known closing `</system-reminder>` suffix. The
suffix flag does not validate reminder contents. No arbitrary suffix or excerpt is
retained. firstCacheChanged now checks the one explicitly permitted history change,
not recursive cache equivalence. Compare with ephemeralCache and resultExact for
result placement; none independently establishes client or filesystem behavior. A text-block-array result yields textString=false; it is not
flattened or treated as a string. Missing/unparsed fields are false, not evidence
of absence; consult parsed/firstHistoryAvailable before interpreting other flags.

These checks do not normalize acceptance: substring and line/suffix checks are
diagnostic only, while firstExact/resultExact use the independent exact contract. Full structural equality, ordered arrivals, permanent
invalidation and the two-match gate remain unchanged. Native projection rebuilds
this snapshot from fixed keys and literal true values; injected fields and strings
are dropped. Tests cover cache-only versus content changes, formatting variants,
valid exact results, safe complete serialization and retained retry/overlap guards.
No raw parent payload, tool output or diagnostic logs were inspected for this change.

## Parent rerun after independent review

Use the exact prebuilt image, fresh tmpfs HOME/state, external network-none,
read-only code/deps and whole-container timeout/reaping prerequisites from
`preview-varlock-messages-README.md`. No worker runs Docker or native executable.
Inside an already-created isolated container, from the experiment directory:

```sh
env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp/empty-parent-home \
  PREVIEW_VARLOCK_NATIVE=parent-network-none \
  ./node_modules/.bin/tsx --eval '
import { probePreviewVarlock } from "./src/task-workspace/preview-varlock.ts";
probePreviewVarlock("/opt/varlock/bin/cli.js", "messages-native-read")
  .then(result => console.log(JSON.stringify(result)));
' > /private-evidence/messages-native-read.json 2> /private-evidence/messages-native-read.stderr
```

Parent creates empty HOME/evidence directories beforehand and substitutes only
verified installed Varlock path. If using compiled modules instead of installed
tsx, compile the entire updated preview-varlock module set into a fresh private
output directory first; do not mix new projection code with stale receiver code. First run standard TLS and no-tools baselines in
separate fresh containers. Inspect safe readProof, native reply and bounded proxy
counts. Exactly two matched requests are required here, not in no-tools mode.
Independent reviewer should check ordered history equality, fixed tool/path/result,
permanent invalidation and complete serialization. No native execution, provider
service, vault, real account, generalized coding workflow or durable recovery is
qualified by these controlled tests. Twenty-second bootstrap supervision remains
unchanged and is not a product runtime limit.
