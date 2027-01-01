# Live-7: gateway policy correction and retained PNG proof

Base `953af80efbca6901a5809a528d52180bfe666f77`. Exact resulting commit/tree and binary range hashes accompany the final response (no self-referential commit). Live-6 engine80ea34d8 was observed completed/code0; full Astra live-6 review read. This increment supersedes live-6's owner-action-marker policy. No application edits, installs, probes, native-provider runs, dispatch, operational policy changes, old-record mutations or pushes.

## Retry correction

Removed the newly introduced unstructured `owner_action_required` veto. True/false/text occurrences are not authenticated account state. Explicit leading HTTP400/401/402/403 remains terminal; billing/quota patterns remain terminal. Both gate and Retry-After still share 520/524 support. Ceilings, scope, persistence, cancellation and admission timings unchanged.

Actual pinned Pi retry-loop + extension session harness now recovers after a 520 response containing nested auth_unavailable/server_is_overloaded and owner_action_required:true, and false/text variants, entering bounded Retry-After cooldown then succeeding on request2. Terminal actual billing/auth/payment cases and exhaustion remain covered. This reconstructs the reported incident semantics from the assignment and `receiver-failure-findings.json`; the original raw private HTTP body was not available locally, so byte-for-byte incident-body replay is not claimed. No real inference was fetched/called, and the old failed record/blocked ledger remains immutable.

## Trusted capture contract

`remote-source-check.ts:checkFormSource` now requires trusted exact `{bundle,member,repository,candidate}` from `git-submission.ts`'s current asserted vector. After unchanged preparation/check commands, only the feature Playwright command receives **`DEVFRAME_FORM_CAPTURE_DIR`**, an absolute fresh directory:

`<invocation-home>/source-captures/check-<random>/`

Not check-home, source checkout, browser cache or Actions artifacts. Each candidate AND repeated check gets a fresh directory; no ambient previous images satisfy missing output. Baseline never receives/requires captures. Direct unbound feature CLI invocation fails closed; production Git submission calls the bound API.

Future native worker must author the existing required production browser spec and use `process.env.DEVFRAME_FORM_CAPTURE_DIR` as the screenshot destination. Save exactly these six PNGs after real assertions against the authorized rendered descriptions:

- `phone-portrait.png`, `phone-landscape.png`
- `tablet-portrait.png`, `tablet-landscape.png`
- `desktop-portrait.png`, `desktop-landscape.png`

For example, use `page.screenshot({path: join(captureDirectory, 'phone-portrait.png')})` after setting the matching viewport and checking the actual form/question/choice Markdown/code-block scenario. Use the corresponding filenames for all six views. Do not create fixtures, copy old images, fabricate screenshots, save secrets, add extra files or author the manifest. Missing environment should fail the feature test rather than silently skip required proof in remote checking. PNG is sufficient; no video requirement. Parent inserts these concrete instructions into the one future authorized task; no local app spec was authored here.

`remote-captures.ts` requires exactly six regular single-link PNG files, each <=2,000,000 bytes and aggregate <=8,000,000 bytes/check. It validates PNG signature, chunk bounds/CRC, header, 8-bit RGB/RGBA non-interlaced raster, bounded inflate/filter bytes, dimensions64–4096 with <=8M pixels. Only IHDR/IDAT/IEND are accepted (no text/metadata). Rejects links/directories, empty/non-media/corrupt/oversized/extra/missing captures. Failed browser/validation attempts are removed, so unsafe partial output cannot poison final retention. This checks meaningful raster size/validity, **not visual correctness** or screenshot authenticity against a malicious test author.

Producer writes create-only `manifest.json` beside images: version/check/invocation, complete bundle digest plus member/repository/exact candidate, each image path/byte size/SHA256/dimensions. Successful check stdout now contains this compact manifest, binding it into the existing exact-vector check journal and review payload rather than discarding it. Source cleanliness and independent review fences remain unchanged. Parent must compare retained source/manifest identities and hashes to that authoritative check record and the actual accepted vector; a manifest alone grants no authority.

`remote-retention.ts` preflights this explicit subtree, validates every capture manifest against actual media and invocation, rejects unexpected paths/links, and rechecks exact hashes as bytes are retained. Existing private immutable chunks/readback and evidence manifest are reused. Evidence manifest file paths are `source-captures/check-<random>/{scenario.png,manifest.json}`; private S3 remains the existing `.../evidence/<execution>/<owner>/chunks/...` and `manifest-<digest>.json` route. No new uploader/service or public artifact. Existing overall **24MB total /8MB per file /1024 entries** limits remain; extra capture attempts may exhaust those limits rather than broaden them. At most64 check directories are preflighted. Parent reads private chunks through existing authorized evidence access and visually inspects actual screenshots before acceptance.

## Actual verification and limits

- `vd-disposable run node --experimental-strip-types --test packages/workflow-runtime/test/inference-retry{,-state,-extension,-session}.test.ts packages/workflow-runtime/test/remote-{captures,runtime}.test.ts`: **24 passed/0 failed/0 skipped**. `/tmp/remote25-live7-focused.log`.
- `vd-disposable` Git-submission regression **7/7** passed (`/tmp/remote25-live7-git.log`); final capture-only regression **2/2** passed (`/tmp/remote25-live7-captures-final.log`).
- Explicit shared-store/cache pnpm lint **370 files**, runtime type-aware/type checks **309 files**, passed. `/tmp/remote25-live7-check-final.log`. An earlier accidental test-only object property edit was caught by type-check and corrected before the final passing run.
- Producer/helper/production-check missing-capture tests; controlled valid64x64 PNGs roundtrip through actual `retainRemoteEvidence` with exact immutable chunk readback and byte/source checks using an in-memory storage seam. Tests reject stale fresh-candidate reuse, changed raster/manifest, links/root escape, oversize/non-media/empty/extra outputs. This is not live S3/IAM or actual UI acceptance.
- No app build/browser/native test, baseline run, health probe or inference. Controlled fixture images never establish application correctness; real screenshots and parent visual inspection remain mandatory.

Parent: independently review combined live-6+7 source, integrate/publish exact approved source and pin existing runtime policy to that immutable reviewed commit without altering historical admissions or model/storage/permission bounds. Preserve newer app history (including parent-observed503057c... descendants), refresh authenticated context/witness for the new never-admitted occurrence after review publication, retain linkage to old execution and supplied human recovery response, and dispatch the **single** authorized fresh linked contribution only after qualification. Never reset/replay old execution `d6dfca39961348db65ab78bd9c637f5133e84f10fff094de2319012cefb74641`; no additional probes. On uncertainty inspect the same finalized occurrence. Parent owns hosted review publication and all integration/push/policy/dispatch operations. Full actual native work, tests/captures, integrated-vector independent review and fenced delivery remain unproven. No new baseline is needed solely for this increment.
