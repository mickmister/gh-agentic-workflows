# Parent-only offline reviewer turn

This separate probe preserves `preview-compose-parent.ts` and its launch-only
contract. The parent reports the managed OpenCode 1.19.6 launch probe passed at
`b839d308f5610cf5f248410055f278a3342f181a`. That is not evidence that this new
turn probe works natively. Independent review must precede parent execution.

After independent approval in `26f27d4a`, the parent ran this probe with
OpenCode 1.19.6 and fixed local model responses. The bridge received one
`revise` submission and returned the expected acknowledgement. The original
reviewer session contained three messages after restart. The separate interview
session stayed empty. All five server starts and cleanups passed. The test
exercised the transport. A live model still needs to assess a code change.

## Runnable boundary

Use the same reviewed image, complete pinned dependency closure (including the
native bundled `@ai-sdk/openai-compatible` provider), functioning loopback and
pinned `/usr/local/bin/opencode` 1.19.6 as the passing launch probe. No package
installation, host mounts, daemon socket, credentials, user config or network
access is permitted. The parent must attest image/provenance and namespace
exclusivity; admission flags plus interface checks do not attest isolation.

```sh
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 65532:65532 \
  --tmpfs /canary:rw,nosuid,nodev,mode=1777 \
  --tmpfs /tmp:rw,nosuid,nodev,mode=1777 \
  --workdir /app/experiments/remote-composition-protocol \
  --entrypoint /usr/local/bin/node CANARY_IMAGE@sha256:VERIFIED_DIGEST \
  --import tsx src/agent-transport/preview-turn-parent.ts \
  --parent-network-none-disposable 120000 \
  > PRIVATE_EVIDENCE/turn.log 2>&1
```

The caller budget supervises the entire probe, starting before workspace/version
work. It is not a product timeout. Do not increase it or relax isolation on
failure. Missing provider dependencies are an image-closure failure, not permission
to download during qualification. No real provider or credential is configured.

## Actual sequence and authority

1. Fresh workspace plus distinct sibling reviewer/interview HOME and XDG storage.
2. Pinned native version verification under the original deadline.
3. Sequential single-use local providers start strict-ready native servers; the
   installed public SDK allocates one real ID in each role home and verifies exact
   identity/directory/no parent and empty history. Confirmed cleanup separates starts.
4. A loopback-only ephemeral OpenAI-compatible fixture is bound to the actual
   reviewer ID. The reviewer provider adds only the fixed synthetic provider config
   to its scrubbed environment. Adapter MCP config still passes the existing strict
   loopback admission. All native tools are denied except `tanstack_submit_review`;
   unrelated dynamic permissions remain rejected; the managed callback grants the
   permitted submission request once. This policy requires native verification.
5. Existing `previewManagedReviewer`, `createPreviewAgents`, real Harness, public
   sandbox middleware and installed adapter own the review turn and MCP bridge.
   The fixture discovers the exact trusted admission in the synthetic user prompt,
   requires the expected bridged tool name, then emits one fixed **revise** tool
   call for the fixed candidate. It cannot approve or supply arbitrary decisions.
6. The next fixture request must contain that tool call's strict `{accepted:true}`
   acknowledgement. Only then does the fixture emit a normal terminal completion.
   `createPreviewAgents` independently requires original session observation,
   exact input binding and successfully completed Harness settlement.
7. Reviewer/interview provider cleanup and host closure precede final fixture
   shutdown. The closed fixture receipt must pass before reopening either home.
   Public SDK reviewer history must be nonempty and contain only the one completed
   submission tool. Its containing message must be an assistant with a nonblank,
   unique message ID in the original session. The tool part needs a nonblank ID,
   the original session ID, matching containing message ID and the exact fixed
   `call_preview_review` call ID, plus the exact submitted envelope/result/ack.
   No transport identity mapping is assumed. The original interview home is
   reopened without prompting; its independent identity and empty history must
   remain unchanged.
8. Every provider's retained cleanup result and fixture/host closure must succeed.
   The same retained final fixture receipt is required again after history readback
   and unconditional cleanup; the original deadline must remain valid before the
   success token. No provisional verification authorizes the parent outcome.

No missing session is recreated on verification. No replacement ID, plain text
verdict, ambiguous tool result, extra fixture request or cleanup failure qualifies.
Only these freshly created synthetic histories are read, in memory; no user/native
configuration or unrelated session payload is inspected or emitted.

## Diagnostics and tests

Stdout success is exactly `preview-turn:revise-history-cleanup-ok`. CLI failure is
`preview-turn:failed` with exit 1. Stderr otherwise contains fixed `{stage,count}`
records: version, native announcement/readiness/cleanup success or failure,
reviewer/interview empty-history, reviewer-history, settled-review,
`fixture-closed-receipt`, and
`fixture-request`, `fixture-call`, `fixture-ack`. Fixture request counts should be
1 then 2; call and ack counts exactly 1. No request content, headers, tokens,
URLs, paths, session IDs, native lines or exceptions are logged.

Controlled tests exercise HTTP/SSE fixture interaction through the real public
bridge core and strict submission boundary, including typed acknowledgement,
wrong session/candidate, absent bridge, rejected acknowledgement, extra requests,
text-only history, failed tool state, endpoint refusal and direct-entry output.
Regressions additionally reject inconsistent part/session/message/call provenance,
submission on a user message, late requests after provisional verification,
overlapping requests, incomplete HTTP bodies and cancellation during body reading.
Additional loopback regressions first complete both legitimate requests and pass
provisional verification, then submit partial headers or unsupported/100-continue
expectations and require retained terminal rejection. A same-socket keep-alive
control completes both requests and obtains a successful closed receipt.
The positive persisted-history fixture includes representative public SDK message,
part, session and call identities, rather than an identity-free tool fragment.
They do not launch native OpenCode or claim a successful adapter turn. The parent
must verify actual OpenAI-compatible request/ack serialization, provider loading,
MCP naming/permissions, native history shape and cleanup in the isolated image.
Any mismatch fails closed; no fallback parser/engine or relaxed predicate is used.

### Final fixture ownership

Request slots are reserved synchronously on arrival, before body consumption.
Only two sequential requests may complete; overlap, malformed/extra/late requests,
HTTP parse errors, truncated bodies or aborted responses poison the fixture.
`verify()` is a provisional observation only. `finalize()` closes admission
synchronously, stops listening, destroys outstanding connections, waits for tracked
handlers and then requires exactly two completed responses and the typed ack.
An outstanding body at shutdown is failure, never a body to wait on indefinitely.
The fixed JSON client must declare a positive Content-Length of at most 1 MiB;
transfer-encoded bodies are refused. A public socket data listener counts the
actual header terminator with a four-byte delimiter state, including split
terminators, and retains only counters, never raw header bytes. Node still parses
all header fields. The request boundary is that counted header end plus the
validated Content-Length; consumed body bytes must match it exactly. A snapshot
of total socket bytes is never credited as a request boundary. Coalesced trailing
bytes therefore fail even when delivered with the legitimate acknowledgement.
Unaccounted bytes (including incomplete headers before ordinary request dispatch)
poison verification and shutdown; socket close also checks that accounting.
This is a narrow framing check for two sequential fixed JSON messages, not a
general HTTP parser. The raw loopback regression sends the second valid body and
an unfinished third header in one write and requires retained rejection; its
clean control splits the first delimiter and obtains successful qualification. Clean idle keep-alive after completed requests is allowed. Public
`checkExpectation` and `checkContinue` events explicitly reject expectations with
417 and retain failure; `upgrade`, `connect` and `clientError` likewise poison the
receipt and close their sockets. Shutdown destroys tracked connections directly
as well as ordinary HTTP connections, preserving prompt cleanup.
Abort under the original deadline also closes sockets. Repeated `close()` and
`finalize()` calls share their respective retained results, including final
qualification rejection. `close()` alone is unconditional cleanup, not a receipt.
This allows failure cleanup without manufacturing success or hanging on an
incomplete request. Native process cleanup must precede finalization, while the
fixture can still observe any unexpected last request.

A passing parent run would qualify only this fixed synthetic **revise** turn and
its original reviewer history plus untouched interview history. It would not prove
real model reasoning, repair continuity, interview execution/tool denial, cross-Node
provider restoration, host containment, general sandbox conformance or product
readiness. Each local provider remains single-use; fresh verification providers
reuse role storage, not destroyed handle metadata.
