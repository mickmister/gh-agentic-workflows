import type { ResultReceipt } from '../../workflow-tools/src/agent-result.ts';

/** Explicit private receipt projection. Text is commentary; result is the sealed
 * authored payload. Overflow never masquerades as an empty successful review. */
export type ManagedReviewTurn = {
  invocation: string; origin: string; role: string; prompt: string; schema: JsonValue;
  resources: JsonValue; completion: JsonValue;
  payload: string; text: string; result: JsonValue; receipt: ResultReceipt;
  status: 'complete' | 'overflow'; evidence: JsonValue;
}
type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type ManagedReview = {
  packet: JsonValue; status: 'complete' | 'partial'; turns: ManagedReviewTurn[];
}

export function managedReview(packet: JsonValue, turns: ManagedReviewTurn[]): ManagedReview {
  return { packet, status: turns.some(turn => turn.status !== 'complete') ? 'partial' : 'complete', turns };
}
