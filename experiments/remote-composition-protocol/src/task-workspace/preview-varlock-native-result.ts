import { projectReadDiagnostic } from './preview-varlock-read.js';
import type { RequestDiagnostic } from './preview-varlock-messages.js';
import type { VarlockCompatibility } from './preview-varlock.js';
import type { DiagnosticCategory, NativeDiagnostics } from './preview-varlock-diagnostics.js';

const categories: DiagnosticCategory[] = ['incompatible-cli-switch', 'proxy-policy', 'tls-trust', 'connectivity',
  'authentication-configuration', 'filesystem', 'timeout', 'unknown'];

function bounded(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(Math.floor(value), 1000) : null;
}

function diagnostics(input: NativeDiagnostics | undefined): NativeDiagnostics | undefined {
  if (!input) return undefined;

  const selected = categories.filter(category => input.categories.includes(category));

  return { categories: selected.length ? selected : ['unknown'], summary: {
    count: bounded(input.summary.count) ?? 0, requests: bounded(input.summary.requests),
    matched: bounded(input.summary.matched), blocked: bounded(input.summary.blocked), saturated: input.summary.saturated === true,
  } };
}

function requestDiagnostic(input: RequestDiagnostic): RequestDiagnostic {
  return {
    authenticationMatches: input.authenticationMatches === true, methodMatches: input.methodMatches === true,
    pathMatches: input.pathMatches === true, queryPresent: input.queryPresent === true, parsed: input.parsed === true,
    prompt: input.prompt === 'exact' || input.prompt === 'additional-text' || input.prompt === 'block-metadata' || input.prompt === 'unparsed' ? input.prompt : 'other',
    tools: input.tools === 'absent' || input.tools === 'empty' || input.tools === 'nonempty' || input.tools === 'unparsed' ? input.tools : 'malformed',
    streaming: input.streaming === 'absent' || input.streaming === 'yes' || input.streaming === 'no' || input.streaming === 'unparsed' ? input.streaming : 'malformed',
    accepted: input.accepted === true, responseSent: input.responseSent === true, replySent: input.replySent === true,
  };
}

/** The entire native return boundary is rebuilt, not redacted or spread.
 * Controlled-mode raw observations never cross this boundary.
 */
export function projectNativeResult(input: VarlockCompatibility): VarlockCompatibility {
  const proof = input.messagesProof;

  return {
    version: '1.26.0', placeholder: 'unobserved',
    substitution: input.substitution === 'observed' ? 'observed' : input.substitution === 'not-attempted' ? 'not-attempted' : 'blocked',
    ...(input.substitution !== 'observed' ? { blocker: 'Native qualification blocked; diagnostic hints are not proof of root cause' } : {}),
    childExecuted: input.childExecuted === true ? true : input.childExecuted === false ? false : 'unobserved',
    nativeReplyObserved: input.nativeReplyObserved === true,
    ...(proof ? { messagesProof: { received: proof.received === true, authenticationMatches: proof.authenticationMatches === true,
      requestAccepted: proof.requestAccepted === true, replySent: proof.replySent === true, invalidated: proof.invalidated === true,
      ...(proof.requests ? { requests: proof.requests.slice(0, 2).map(requestDiagnostic) } : {}) } } : {}),
    ...(input.implementStages ? { implementStages: { sessionObserved: input.implementStages.sessionObserved === true,
      terminalSuccess: input.implementStages.terminalSuccess === true, changesExact: input.implementStages.changesExact === true,
      qualified: input.implementStages.qualified === true } } : {}),
    ...(input.implementProof ? { implementProof: { requests: bounded(input.implementProof.requests) ?? 0,
      firstAccepted: input.implementProof.firstAccepted === true, acknowledgement: input.implementProof.acknowledgement === true,
      replySent: input.implementProof.replySent === true, invalidated: input.implementProof.invalidated === true } } : {}),
    ...(input.readProof ? { readProof: { requests: bounded(input.readProof.requests) ?? 0,
      firstAccepted: input.readProof.firstAccepted === true, resultMatches: input.readProof.resultMatches === true,
      replySent: input.readProof.replySent === true, invalidated: input.readProof.invalidated === true,
      ...(input.readProof.secondRequest ? { secondRequest: projectReadDiagnostic(input.readProof.secondRequest) } : {}) } } : {}),
    ...(input.proxyProof ? { proxyProof: { summaryObserved: input.proxyProof.summaryObserved === true,
      singleMatchedRequest: input.proxyProof.singleMatchedRequest === true } } : {}),
    ...(input.nativeDiagnostics ? { nativeDiagnostics: diagnostics(input.nativeDiagnostics) } : {}),
    ...(input.bindingProof ? { bindingProof: {
      inheritedProxyLoopback: input.bindingProof.inheritedProxyLoopback === true,
      inheritedNodeTrustsProxy: input.bindingProof.inheritedNodeTrustsProxy === true,
      inheritedNodeTrustsReceiver: input.bindingProof.inheritedNodeTrustsReceiver === true,
      inheritedBypassesLoopback: input.bindingProof.inheritedBypassesLoopback === true,
      proxyCaAvailable: input.bindingProof.proxyCaAvailable === true,
      separateTrust: input.bindingProof.separateTrust === true,
      childTrustsProxyOnly: input.bindingProof.childTrustsProxyOnly === true,
      childBypassEmpty: input.bindingProof.childBypassEmpty === true,
      placeholderPresent: input.bindingProof.placeholderPresent === true,
      placeholderIsRaw: input.bindingProof.placeholderIsRaw === true,
    } } : {}),
    observations: [],
    nativeStages: input.observations.map((observation, index) => ({
      stage: index === 0 ? 'rules' : 'execution',
      status: observation.signal !== null ? 'signaled' : observation.exit === 0 ? 'completed' : observation.exit === null ? 'unobserved' : 'failed',
      supervisionTimedOut: observation.supervisionTimedOut === true,
    })),
  };
}
