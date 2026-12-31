import { z } from 'zod';
import { createR2Runner } from './runner.js';
import { formSchema } from '../.build/shared/forms.js';

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const review = z.object({ runId: id, workflowId: z.string().min(1), workflowVersion: z.string().min(1),
  stepId: z.string().min(1), name: z.string().min(1), revision: z.number().int().nonnegative(), form: formSchema }).strict();
const command = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('run'), runId: id, workflowId: z.enum(['local-release', 'local-budget']), input: z.unknown() }).strict(),
  z.object({ operation: z.literal('inspect'), runId: id }).strict(),
  z.object({ operation: z.literal('status'), runId: id }).strict(),
  z.object({ operation: z.literal('recover'), runId: id }).strict(),
  z.object({ operation: z.literal('answer'), review, answers: z.unknown() }).strict(),
]);

/** No ambient SDK configuration: all connection fields are explicitly supplied. */
export function productionOptions(env: NodeJS.ProcessEnv): Parameters<typeof createR2Runner>[0] {
  const endpoint = env.AWS_ENDPOINT_URL_S3 ?? '';
  const url = new URL(endpoint);
  const bucket = env.S3_CACHE_BUCKET ?? '';
  const region = env.AWS_DEFAULT_REGION;
  const accessKeyId = env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = env.AWS_SECRET_ACCESS_KEY;
  const prefix = env.ALOHAK_R2_PREFIX ?? '';

  if (url.protocol !== 'https:' || !/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(url.hostname) ||
      url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('Invalid config');

  // A separate deployment namespace cannot overlap qualification/ or test/ fixtures.
  if (!/^deployment\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\/$/.test(prefix) ||
      !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) || !region?.trim() ||
      !accessKeyId?.trim() || !secretAccessKey?.trim() || env.ALOHAK_R2_CONDITIONAL_WRITES !== 'QUALIFIED') throw Error('Invalid config');

  return { bucket, prefix, conditionalWrites: true, client: { endpoint: url.origin,
    region, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey } } };
}

export interface CliIO { stdout(text: string): void; stderr(text: string): void }

/** Internal dependency seam for loopback tests only. The executable never accepts a factory. */
export async function executeCommand(raw: string, env: NodeJS.ProcessEnv, io: CliIO,
  factory: typeof createR2Runner = createR2Runner): Promise<number> {
  let options: ReturnType<typeof productionOptions>;

  try { options = productionOptions(env); }
  catch { io.stderr('ALOHAK_CONFIG_INVALID\n');

 return 1; }

  let parsed: z.infer<typeof command>;

  try {
    if (Buffer.byteLength(raw) > 65_536) throw Error('Too large');

    parsed = command.parse(JSON.parse(raw));
  } catch { io.stderr('ALOHAK_COMMAND_INVALID\n');

 return 1; }

  let runner: ReturnType<typeof createR2Runner> | undefined;
  let result: unknown;

  try {
    runner = factory(options);

    switch (parsed.operation) {
      case 'run': result = await runner.run(parsed.workflowId, parsed.input, parsed.runId); break;
      case 'inspect': result = await runner.inspect(parsed.runId); break;
      case 'status': result = await runner.status(parsed.runId); break;
      case 'recover': result = await runner.recover(parsed.runId); break;
      case 'answer': result = await runner.answer(parsed.review, parsed.answers); break;
    }
  } catch {
    io.stderr('ALOHAK_OPERATION_FAILED\n');

    return 1;
  } finally {
    // close() only disposes SDK resources; it neither releases nor retries a drive.
    try { runner?.close(); }
    catch { io.stderr('ALOHAK_OPERATION_FAILED\n');

 return 1; }
  }

  io.stdout(`${JSON.stringify(result ?? null)}\n`);

  return 0;
}
