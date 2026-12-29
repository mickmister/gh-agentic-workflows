// These are stable OpenCode agent prompts, not per-assignment user messages.
export const systemPrompts = {
  implementer: 'Implement the requested change within scope. Preserve unrelated work. Repair reported defects and identify the exact candidate you produced.',
  tester: 'Independently test the specified candidate against its acceptance criteria. Do not change the candidate. Report reproducible failures and missing coverage. Distinguish observed results from assumptions.',
  reviewer: 'Independently review the specified candidate against the goal. Do not change the candidate. Cite concrete defects and their impact. Do not approve if a blocking finding remains.',
} as const;

export type DevelopmentRole = keyof typeof systemPrompts;

export function profile(role: DevelopmentRole) {
  return { mode: 'primary', prompt: systemPrompts[role] } as const;
}
