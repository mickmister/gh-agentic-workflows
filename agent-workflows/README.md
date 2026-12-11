# Authored agent workflows

This directory owns first-party workflow deployments, QRSPI routing/gate semantics,
role contracts, approval interpretation and workflow-selected execution policy.
Spec Kit alone schedules execution. A completed engine step is not approval.

- `qrspi/*.yml` and `qrspi/helpers/`: active native graphs and methodology helpers.
- `development/`, `review.yml`, `bundle-review.yml`: deployment-owned resources.
- `catalog.json`: workflow discovery metadata; discovery grants no authority.

The pristine QRSPI+ snapshot is now [`../vendor/qrspi/`](../vendor/qrspi/), not
`qrspi/`. Its upstream source/build/tools/tests, MIT license, provenance and version
are preserved byte-for-byte. Upstream: dfrysinger/qrspi-plus, revision
`845c934d35afe504c9b7ab8d33185abd502aef3e`, version 0.7.5. Read its nested
instructions before changing vendor content; validate build synchronization in a
disposable copy rather than regenerating the pinned snapshot in place.

Reusable Node mechanics belong to `../packages/workflow-runtime/`; browser/workerd
contracts belong to `../packages/workflow-tools/`; GitHub API/credentials/Actions
and operator transport belong to `../.github/integrations/workflows/`. Workflow helpers
may compose those capabilities, but runtime mechanics must not select methodology,
route human gates or become a second scheduler.

Install and run checks/tests from the repository root; see
[`../packages/workflow-runtime/README.md`](../packages/workflow-runtime/README.md).
