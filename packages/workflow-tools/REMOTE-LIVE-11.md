# Live-11 — bound final output, not JSON event-stream verbosity

Base4991de129cb4d32fd0011e634cda192f6a63240a. Exact commit/tree/new binary diff hash accompany handoff. Source-only correction; parent owns review/publication/integration/push/immutable runtime repin and future linked contribution execution. No credential reads, live probes, dispatch, application edits, installation, delegation, claim reset/replay or global config. Consolidation remains deferred.

## Demonstrated cause and narrow correction

Receiver49972450349 at4991de1: read-only inspection of `.workflow-evidence/remote25-live-9/retained/native/3ee17aba11c16d52ca9473ef768fa75251c58a1654a173e23ee3e2e259687225/failure.json` confirms kind output-bound, observedBytes1000406, code null, signal SIGKILL, retainedBytes48000. No original stdout/stderr/provider text or retained credential files were exposed. Parent reports canonical session115054bytes/37rows/16toolcalls, one source write and no commit/submit/check/review/delivery; all22files210139bytes verified against private manifestaff0bdd8d90f902feb6c52c6cd55e28765b53ce8852664dd34f4ff157c665968. This establishes an output-bound failure for this occurrence, not the cause of historical49957716435.

`src/agent-invocation.ts:piAgentTurnHost.run` now invokes `pi-launch.ts --mode text --print` instead of json. Actual pinned Pi1.5.2 `dist/cli/args.js` supports text/json/rpc. `dist/modes/print-mode.js:runPrintMode` emits every event in json mode; text mode emits only last assistant text and reports error/aborted/length failures on stderr with nonzero exit. `dist/modes/json-event.js` removes partial snapshots but each streamed delta still has framing, and completed message/tool events repeat useful content. Enough small deltas therefore exceed stdout allowance independently of canonical session size.

Production consumer requirements: host writes stdout/stderr to private capture.json, but verifies canonical session.jsonl with `NativeCapture`/`verifyAgentTurn`, derives final text/native identity there and validates declared result schema there. No canonical result parser consumes JSON stdout. Text mode is the smallest supported correction; no new event filter/inference engine or stream drain. Original1MB remote output cap, 2048000-byte session cap, NativeCapture validation, final result/schema checks, private process/capture/bridge diagnostics, cancellation/deadline/owned POSIX process group and descendant-pipe containment, quiescence, busy/uncertain/no-replay and private evidence bounds all unchanged. Canonical messages/tool results are not truncated. Text mode may newly fail promptly on actual Pi errors/length truncation, as appropriate; it does not turn them into success.

## Meaningful actual-pinned regression

`test/native-print-mode.test.ts` drives **actual Pi via production host/pi-launch** against controlled loopback OpenAI-compatible streaming responses. It supplies read content, a42KB write argument in5-character deltas and final assistant text. Test-only trusted process seam changes just mode back to json and runs actual child: unchanged1000000-byte cap is reproduced as output-bound with observedBytes>1000000. Same workload through unmodified text host completes, performs actual fixture write, retains both actual tool results in verified canonical session, validates native ID/final result and captures just final text on stdout below cap. Canonical session remains below unchanged limit. Initial160-character delta fixture did not reach old cap; test was strengthened to5-character deltas, not weakened to a mode-string assertion. A second actual text-mode turn with intentionally oversized final text and1000-byte test allowance still fails output-bound and privately retains observed byte metadata. Existing production true oversized-process/cancellation/private-diagnostics tests remain.

```sh
SPECKIT_CLI=/var/tmp/vibe-kanban/worktrees/46e5-vd-multi-instanc/worktrees/gh-agentic-workflows-pinned-launcher/.github/qrspi-spec-kit/.venv/bin/specify \
vd-disposable run node --experimental-strip-types --test \
 packages/workflow-runtime/test/{native-print-mode,bridge-diagnostics,native-failure,agent-invocation,remote-native,remote-runtime,remote-captures,git-submission}.test.ts
pnpm --store-dir /var/tmp/vibe-kanban/worktrees/.pnpm-store/v11 --cache-dir /home/vkuser/.cache/pnpm run lint
pnpm --store-dir /var/tmp/vibe-kanban/worktrees/.pnpm-store/v11 --cache-dir /home/vkuser/.cache/pnpm run check:runtime
```

Aggregate `/tmp/remote25-live11-focused.log`: **47 passed/0 failed/0 skipped**, including installed pinned Spec Kit seam (loopback only). Focused print reproduction `/tmp/remote25-live11-print.log`; final lint/types `/tmp/remote25-live11-check.log` and exact committed whitespace results accompany handoff. Own existing dependencies only, explicitly requested pinned CLI executable, vd-disposable fixtures cleaned. Controlled tests are not live provider/native-contribution/S3/browser/delivery acceptance.

Parent independently reviews exact committed source, publishes/integrates/pushes and repins existing receiver runtime before a new authorized linked occurrence. Do not relaunch old49972450349 or rewrite its record; reconcile any uncertain effects on original handles. Renewed continue-until-success authority belongs to parent. No successful application contribution is claimed by source readiness.
