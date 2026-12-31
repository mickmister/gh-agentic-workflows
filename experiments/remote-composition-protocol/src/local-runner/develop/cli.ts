import { resolve } from 'node:path';
import { inputSchema } from './contracts.js';

// Public compiled host seam, not an implicit product host or an alternate drive.
export { createDevelopWorkflow } from './workflow.js';
export type { DevelopPorts, DevelopInput, Work, Changes, Candidate, Check, Review } from './contracts.js';

export function developCommand(args: string[]): never {
  const values: Record<string, string> = {};

  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];

    if (!['--workspace', '--task'].includes(flag) || !value || flag in values) throw Error('Usage: alohak run develop --workspace <path> --task <text>');

    values[flag] = value;
  }

  if (!values['--workspace'] || !values['--task']) throw Error('Usage: alohak run develop --workspace <path> --task <text>');

  // Resolve user paths at the CLI boundary. Run identity is supplied by the future trusted host.
  inputSchema.pick({ workspace: true, task: true }).parse({ workspace: resolve(values['--workspace']), task: values['--task'] });

  throw Error('Develop unavailable: no trusted workspace/agent host and claimed native drive wired. No task was started.');
}
