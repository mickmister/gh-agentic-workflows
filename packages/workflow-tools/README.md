# Workflow capability candidate

Owner: task-16a.12.7. This is the candidate shared Devframe definition/invocation
package, not a released or installed MCP server and not the completed cutover.

All tool names, schemas, descriptions and validated handlers originate in
`src/definitions.ts`. Direct Pi, official-SDK MCP, CLI and Actions projections call
the same Devframe invocation. Arguments are one flat object across adapters, not
the stock positional `arg0` envelope. A fresh collector/context is bound per call.
Authorization, actor, signal, services and allowed exposure come from trusted hosts.

Submitted defaults are receipt-backed standalone results, configured private-store
onboarding and explicit workflow publication. Publication modes remain configurable.
Cross-repository source identity includes the pinned unchanged dependency context.

`npm run check`, `npm test` and `npm run bundle` qualify this layer only. Runtime
service implementations, atomic durable admission, actual Git/source-vector work,
canonical onboarding, deployment catalog loading, human continuation, review
publication, source-repo actions/workflow_call, released consumer integration and
real OpenCode/browser acceptance still require implementation. No legacy executor
has been wrapped as a Devframe service or switched on behind a fallback. Keep the
candidate private until the complete replacement is qualified and released.

The browser bundle uses the documented narrow Devframe 1.4.0 unused Node import
annotation and fails on any surviving external import. This does not qualify raw
unbundled browser imports, workerd execution or a deployed authenticated service.

## Registered agent results

`agent_result_submit({key,payload})` uses the dependency-free protocol and service
in `src/agent-result.ts`. The trusted host binds invocation, session, occurrence,
context and validator identity; these are not caller-controlled arguments. Payload
semantics belong to that workflow's validator. Identical submissions return the
same receipt; conflicting sealed intent and corrupt/foreign records fail closed.
Task effects must be denied after sealing, including an uncertain write outcome.

The service requires an already-authorized single owner and immutable persistence
with readback. Its local serialization queue is not distributed admission or
stale-worker fencing. The native development/review adapter consumes this same
service and input schema. Generic graph registration, cross-job restoration and
the released all-surface runtime binding remain separate acceptance work.
