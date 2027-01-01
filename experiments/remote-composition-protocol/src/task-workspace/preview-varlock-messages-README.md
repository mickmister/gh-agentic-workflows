# Parent-only pinned Claude headless / Varlock Messages fixture

## Separate Read-only canary

`messages-native-read` is a distinct two-request offline tool canary; see
`preview-varlock-read-README.md` for its fixed Read operation, separate proof,
parent rerun and unqualified native-output-format assumption. It does not change
the no-tools contract or its single-match qualification below.

## Implemented, not natively qualified

`probePreviewVarlock(cli, 'messages-controlled')` runs the existing controlled Node
CONNECT/TLS client through installed public Varlock 1.26.0 against an owned HTTPS
`/v1/messages` fixture. The rule uses strict egress and substitutes only
`header:x-api-key` on loopback POST `/v1/messages`. Effective rule is checked before
requesting. Disposable receiver certificate trust and explicit proxy CA verification
remain enabled. The child gets a placeholder; the receiver accepts only the fixed
synthetic key, fixed harmless user prompt and absent/empty tools. It replies with
`PREVIEW_OFFLINE_OK`, JSON or Messages SSE. Headers/bodies are not logged or retained.

`probePreviewVarlock(cli, 'messages-native')` is **parent-only**. No native client or
Docker execution was performed in this lane. It requires external network-none
Linux container enforcement, checks `/.dockerenv` and absence of nonloopback route
entries, verifies `/opt/claude/claude --version` matches **2.1.237**, then invokes
public headless CLI with fixed prompt, `--tools ''`, empty strict MCP config,
empty setting sources, no session persistence and text output. No repository prompt
or task is used. Native output is compared to the fixed reply and discarded from
returned evidence; only fixed statuses, booleans, bounded counts and diagnostic
categories are returned. Native `observations` is always empty.

This pinned executable/version follows existing `native-bash-preflight.ts`; it is
not assumed to equal the SDK package's bundled CLI. No SDK or private proxy API is
added. Native mode must receive a synthetic API key placeholder from Varlock, never
OAuth, user config, real account or any host credential. This tests local transport
compatibility only, not legitimate provider authentication or account behavior.

## Pinned native-only contract (parent-demonstrated, awaiting rerun)

The parent demonstrated one matched synthetic request and fixed native reply in a
temporary compiled fixture. Only its designated predicate lines were inspected;
no raw payload or diagnostics were copied. This implementation has not launched
Claude or Docker. Native args now start with `--bare --system-prompt 'Respond only
to the fixed offline test.'`; all existing no-tools, strict MCP, version, TLS and
network-none requirements remain intact.

`nativeMessagesContract` is separate from the unchanged controlled predicate.
Native requires POST **exactly** `/v1/messages?beta=true`, matching synthetic key,
stream true, tools present as an empty array and exactly one user message with
only role/content keys. Content must be two ordered text blocks: the pinned
system-reminder literal containing only the current UTC date context, then the
exact fixed prompt with only `cache_control: {type: 'ephemeral'}`. Reminder and
prompt block keys are exact. Date capture must equal current UTC date; extra text,
substitutions, stale dates, keys, blocks/messages, tools, query parameters and
repeat requests are rejected. The demonstrated reminder permits whitespace and
an optional period after the date, but no extra context. Top-level API fields
such as model/max_tokens/system remain outside the user-envelope predicate, as in
the designated demonstrated code; user-content/metadata keys are not wildcarded.

Controlled `/v1/messages` continues to accept only its original one-text request;
it never accepts the native reminder envelope or beta query. The native handler
never accepts the controlled envelope. Native diagnostic prompt is `exact` only
when the complete native envelope predicate passes. A controlled exact string or
single exact text block sent to native mode is rejected and classified `other`,
not `exact`. Existing `additional-text` and `block-metadata` mismatch hints remain
available; these classifications never grant acceptance. Full native-result
projection regressions cover both rejected controlled shapes, preserved mismatch
hints and a valid native envelope projecting `exact`. All returned fields remain
allowlisted and no reminder/date/user content is retained. Repeats permanently
invalidate qualification and the proxy must still report exactly one matched
request with zero blocks. UTC rollover during startup can fail closed; rerunning
requires a new parent-authorized disposable run, never automatic replay.

After independent review, parent uses the existing exact network-none invocation
below with `messages-native` (source via installed tsx, or the parent's compiled
module path). Run `messages-standard` first in a separate fresh container as the
controlled TLS baseline. No change to the invocation's trust/isolation prerequisites
is required. Independent review should check exact block/key matching, date capture,
query equality and controlled/native separation; it is not claimed complete here.

## First/second request observations

Parent reports that c568290 reached the receiver with two matched proxy requests;
that aggregate result did not establish why the fixed contract was rejected. It
has not been replayed with Claude here.

`messagesProof.requests` now retains at most the first two request diagnostics,
reserved in arrival order before reading bodies. Each record contains only:

- independent synthetic authentication, POST method, fixed pathname match, and
  query-presence booleans (no query/path/header values);
- JSON parse boolean and prompt class: exact, additional-text, block-metadata,
  other or unparsed; tools absent/empty/nonempty/malformed/unparsed;
- streaming absent/yes/no/malformed/unparsed;
- accepted, responseSent and fixed replySent booleans.

`pathMatches` compares the pathname before `?` for diagnosis only. In controlled
mode any query fails the original exact URL gate; native mode requires exactly
`?beta=true` and rejects all other query forms. `block-metadata` means one text block
with exact prompt text but additional keys; no key names or values are retained.
`additional-text` indicates fixed prompt plus extra text/blocks, not permission to
accept it. Other structural mismatches remain `other`. `responseSent` means the
handler completed its response end call, not proof of delivery at the client.

These records never get overwritten by later requests. Any additional request or
rejection still permanently invalidates aggregate qualification, with no retry.
The two-record cap is diagnostic retention only; further requests still invalidate.
Native safe projection explicitly reconstructs each record and filters every enum;
no raw data or arbitrary fields cross the complete result boundary. Tests cover
success then rejection, rejection then retry, extra text/block metadata, malformed
JSON/tools/stream, query presence and full native serialization. Existing local
TLS tests remain intact. Independent reviewer verification and the next isolated
parent-native observation remain outstanding; no native success is inferred.

## Process-local trust and routing binding correction

Parent reports native 2.1.237 emitted a TLS hint with zero proxy requests and no
receiver request. This does not establish root cause. A new `messages-standard`
mode launches a controlled child that records only booleans, then uses installed
`/usr/bin/curl` with standard HTTPS_PROXY/NO_PROXY/CA environment handling (no
manual CONNECT, --proxy, --insecure, redirects or external destination).

Observed with installed Varlock 1.26: child inherits loopback HTTPS proxy and
NODE_EXTRA_CA_CERTS pointing to the proxy CA, not the receiver CA. It also inherits
a no-proxy value covering loopback. Thus absence of proxy CA was **not** observed
in this controlled Node child; loopback bypass is a concrete configuration issue,
not proof that it caused Claude's TLS failure.

The generated child-only launcher now explicitly clears both NO_PROXY/no_proxy
and sets NODE_EXTRA_CA_CERTS, SSL_CERT_FILE and CURL_CA_BUNDLE to the disposable
proxy CA before spawning curl or the parent-only native executable. Varlock itself
continues to receive only the disposable receiver certificate through its own
NODE_EXTRA_CA_CERTS. No global trust changes or verification bypass occur. These
are separate processes and separate trust legs. This trust-binding correction
left native arguments and network-none guards unchanged; the later pinned-contract
increment above adds the demonstrated bare/system-prompt arguments. Native execution uses this launcher so trust variables are
present before the native process starts. Booleans are projected explicitly into
the path-free native result; native placeholder classification remains unobserved.

Observed standard curl Messages request succeeded with one matched proxy request
and fixed reply. A negative receiver-only child CA case fails TLS before reaching
the receiver. `messages-wrong-ca` is controlled test-only behavior, not a native
fallback. The original manual CONNECT tests remain for comparison. The parent
image additionally needs `/usr/bin/curl` for `messages-standard`; no installation
is performed here. Parent should run `messages-standard` then `messages-native`
using the precise container prerequisites and command below, replacing only the
mode string for the control. No Docker or native execution was performed here.

Review checkpoints: receiver trust is only on the proxy process; child trust is
only the proxy CA; loopback bypass is explicitly empty; TLS verification remains
on; strict rule, fixed request, single-match requirement and all safe return
projections remain closed. Curl success does not prove Claude/Bun honors these
variables or accepts the fixed request. An independent parent/reviewer should
check those trust boundaries and the next isolated native evidence; no delegated
review or native success is claimed by this lane.

## Minimal native diagnostic hints (next parent run)

Parent reports the compiled controlled mode passed in a fresh network-none
container; pinned native version/rules checks passed but proxy run exited 1,
receiver saw no request and the proxy did not show a single matched request.
That parent-reported result is not a locally replayed native observation and does
not identify a root cause.

Native execution now returns `nativeDiagnostics` before discarding stdout/stderr:
fixed category hints only (`incompatible-cli-switch`, `proxy-policy`, `tls-trust`,
`connectivity`, `authentication-configuration`, `filesystem`, `timeout`, `unknown`)
and bounded public proxy summary counts. Counts saturate at 1000 with an explicit
`saturated` flag; absent or multiple summaries yield null request/match/block
counts. These display bounds are not runtime/product limits and do not change the
strict unsaturated qualification check. Supervision timeout is recorded explicitly;
a signal alone is not classified as a timeout.

No text excerpts, headers, bodies, credential values or diagnostic paths are
returned by this classifier. Input is untrusted: recognizable words may be quoted,
misleading or forged, so categories/counts are **not proof of root cause or origin**.
They never grant qualification or change routing/trust/authentication settings.
Unknown failures stay unknown; parent should not infer a safe remediation from a
hint alone. The exported native entrypoint applies `projectNativeResult` to the
entire result, including missing-rule and failed-rule early returns. No native
command arguments, executable/schema/certificate paths, raw rules output or raw
execution output survive. `nativeStages` contains only fixed stage/status labels
and supervision booleans. Other evidence fields are rebuilt explicitly, not spread
from the internal object. Prerequisite/launch/cleanup exceptions also use one fixed
public message without the original error payload. Controlled modes retain their
existing command/stdout/stderr observations for private offline test evidence.

Regression tests serialize complete native results with synthetic paths, headers,
arbitrary bodies and injected extra fields in rule/execution observations. They
cover early missing/failed rules, failed execution and successful-result shapes;
controlled observation objects remain unchanged.

Static argument audit (no client execution or external fetch): installed public
SDK declarations document empty tools, setting sources, persistence and strict
MCP options; its launcher contains all six CLI spellings used here (`--tools`,
`--mcp-config`, `--strict-mcp-config`, `--setting-sources`,
`--no-session-persistence`, `--output-format`). Existing pinned native canary uses
empty setting sources and disabled persistence but enables Bash; it does not prove
this exact no-tools direct CLI combination. Parent's pinned version success proves
only `--version`, not every argument. This historical audit predates the bare and
system-prompt additions described above. Strict qualification gates remain intact;
actual pinned direct CLI acceptance remains a parent-only compatibility question.

## Evidence integrity corrections

Native success requires exactly one public proxy summary reporting one request,
one match and zero blocks, plus exit 0, no signal, fixed reply and valid receiver
proof. Missing, duplicate, zero-match or blocked summaries fail qualification.
The summary is parsed before native output is discarded; only `proxyProof`
booleans survive. Receiver authentication alone cannot establish proxy participation.

Native placeholder delivery is `unobserved`, because the native client does not
write the controlled client's proof file. A verified fixed native reply establishes
`childExecuted: true`; otherwise execution is `unobserved`. No placeholder failure
or success is inferred from missing controlled-client evidence.

The controlled receiver requires exactly one user message containing the exact
fixed string or one exact text block, and absent or empty-array tools. Native mode
instead requires the separate two-block envelope above, streaming and empty-array
tools. Extra content/messages, malformed tools, parse errors or any additional
request permanently invalidate qualification in either mode. Retries are not silently accepted. Report native request differences
as compatibility blockers rather than widening this contract without parent review.
Counterexample regressions cover missing/zero/unsuccessful proxy summaries, extra
prompt content, malformed tools, and successful/rejected request sequences.

## Exact parent prerequisites

Parent must supply a prebuilt disposable container with:

- **External `--network=none` enforcement**, no host network, mounted sockets,
  credentials, host HOME, agent sessions, repository config, devices or cloud tools.
  The environment marker and route check are additional refusal checks, not proof
  of isolation. No Docker command is executed by this fixture or this lane.
- Read-only experiment code and already-installed deps, Node/tsx, `/usr/bin/openssl`,
  public Varlock **1.26.0** at a known absolute `bin/cli.js`, and the approved pinned
  `/opt/claude/claude` **2.1.237**. No downloads/installs at runtime.
- Fresh writable tmpfs `/tmp`, empty disposable HOME/XDG directories, minimal env,
  and private output capture outside any workflow journal. No writable product
  checkout. All receiver/proxy listeners remain loopback inside that one container.
- Parent supervision/reaping of the entire container on timeout or abnormal exit.
  Existing 20-second process-group timer is experiment supervision, not a product
  runtime limit or sufficient descendant/container lifecycle enforcement.

Inside that already-created network-none container, from the experiment directory:

```sh
env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp/empty-parent-home \
  PREVIEW_VARLOCK_NATIVE=parent-network-none \
  ./node_modules/.bin/tsx --eval '
import { probePreviewVarlock } from "./src/task-workspace/preview-varlock.ts";
probePreviewVarlock("/opt/varlock/bin/cli.js", "messages-native")
  .then(result => console.log(JSON.stringify(result)));
' > /private-evidence/messages-native.json 2> /private-evidence/messages-native.stderr
```

Parent creates the empty home and private evidence directories beforehand; replace
`/opt/varlock/bin/cli.js` only with the image's verified installed public entrypoint.
Do not invoke this on the host or merely set the marker without isolation.

## Observations and unresolved compatibility gates

Observed locally with **controlled clients only**: real TLS/public Varlock request,
synthetic x-api-key substitution, fixed no-tools JSON reply, strict effective rule
and one matched request. Unit tests validate SSE text event order/end-turn and
rejection of tool declarations, bad auth and unexpected paths. Existing placeholder
and Authorization substitution probes remain intact.

Unobserved: pinned Claude's acceptance of API-key placeholder format, proxy env/CA
handling, base URL override, the listed public CLI switches, initial settings/auth
behavior, Messages streaming parsing and fixed reply rendering. An unsupported
switch, extra endpoint, tools declaration, failed auth or different output must be
reported as a blocker, not repaired by enabling tools, weakening strict routing,
disabling TLS verification or adding credentials. No native success is claimed.
CLI may emit generic-placeholder format warnings; actual SDK validation is not
qualified by controlled Node tests. OAuth/OpenCode and external provider use remain
outside this fixture. Positive routing does not establish sandbox or direct-egress
prevention beyond the parent's externally enforced container.

Focused nonnative checks, separately:

```sh
./node_modules/.bin/tsc --noEmit
PREVIEW_VARLOCK_CLI=/absolute/installed/varlock/bin/cli.js \
  ./node_modules/.bin/tsx --test src/task-workspace/preview-varlock.test.ts \
  src/task-workspace/preview-varlock-messages.test.ts
```
