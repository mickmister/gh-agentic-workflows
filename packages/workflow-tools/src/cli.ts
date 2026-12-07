import { invoke, type Invocation } from './definitions.ts';

/** CLI and Actions callers invoke the same definition, not a second operation switch. */
export function call(context: Invocation, name: string, input: unknown) {
  return invoke(context, name, input);
}

/** Maintained trusted-host entry; argument JSON cannot supply context/services. */
export async function callWithContext(contextFor: import('./definitions.ts').ContextFactory, callId: string, signal: AbortSignal, name: string, input: unknown) {
  return call(await contextFor(callId, signal), name, input);
}
