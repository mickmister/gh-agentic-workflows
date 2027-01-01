import { fixturePrompt } from './preview-varlock-messages.js';

function keys(value: unknown, expected: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
}

/** Shared pinned reminder block, including exact keys and the current UTC date. */
export function nativeReminderContract(reminder: unknown, now = new Date()): reminder is { type: 'text'; text: string } {
  if (!keys(reminder, ['type', 'text']) || reminder.type !== 'text' || typeof reminder.text !== 'string') return false;

  const match = /^<system-reminder>\s*As you answer the user's questions, you can use the following context:\s*# currentDate\s*Today's date is (\d{4}-\d{2}-\d{2})\.?\s*IMPORTANT: this context may or may not be relevant to your tasks\. You should not respond to this context unless it is highly relevant to your task\.\s*<\/system-reminder>\s*$/.exec(reminder.text);

  return match !== null && match[1] === now.toISOString().slice(0, 10);
}

/** Pinned native-only user envelope; does not alter the controlled contract.
 * Date is checked against UTC at validation time, never copied from a request.
 */
export function nativeMessagesContract(input: unknown, now = new Date()): boolean {
  if (input === null || typeof input !== 'object') return false;

  const body = input as Record<string, unknown>;

  if (body.stream !== true || !Array.isArray(body.tools) || body.tools.length !== 0 ||
    !Array.isArray(body.messages) || body.messages.length !== 1) return false;

  const user = body.messages[0];

  if (!keys(user, ['role', 'content']) || user.role !== 'user' || !Array.isArray(user.content) || user.content.length !== 2) return false;

  const [reminder, prompt] = user.content;

  if (!nativeReminderContract(reminder, now) ||
    !keys(prompt, ['type', 'text', 'cache_control']) || prompt.type !== 'text' || prompt.text !== fixturePrompt ||
    !keys(prompt.cache_control, ['type']) || prompt.cache_control.type !== 'ephemeral') return false;

  return true;
}
