import { invoke, type Invocation } from './definitions.ts';

/** CLI and Actions callers invoke the same definition, not a second operation switch. */
export function call(context: Invocation, name: string, input: unknown) {
  return invoke(context, name, input);
}
