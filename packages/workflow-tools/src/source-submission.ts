// Portable Git reference authority. No file-list/source archive contract.
import { z } from 'zod';
import { name, repository, commit } from './contracts.ts';
import { remoteDigest } from './remote-contract.ts';
export const sourceSubmission = z.strictObject({ entries: z.array(z.strictObject({ member: name, repository, base: commit, tip: commit, destinationBase: commit.optional() })).min(1).max(16) })
  .refine(value => new Set(value.entries.map(entry => entry.member)).size === value.entries.length, 'Duplicate source member')
  .refine(value => new Set(value.entries.map(entry => entry.repository)).size === value.entries.length, 'Duplicate source repository')
  .refine(value => value.entries.every((entry, i) => i === 0 || value.entries[i - 1].member < entry.member), 'Submission vector must be member-sorted');
export type SourceSubmission = z.infer<typeof sourceSubmission>;
export async function submissionIdentity(value: SourceSubmission) { return remoteDigest(['git-submission-v1', sourceSubmission.parse(value)]); }
export const bundleReview = z.strictObject({ bundle: z.string().regex(/^[a-f0-9]{64}$/), verdict: z.enum(['approve', 'reject']), feedback: z.string().max(12000) });
