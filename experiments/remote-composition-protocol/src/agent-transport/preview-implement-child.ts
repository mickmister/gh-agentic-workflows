import { requireNativeContainer } from '../task-workspace/preview-varlock-messages.js';

// Executed only by the guarded Varlock child. Never run on a worker/host.
try {
  await requireNativeContainer();
  const { readFile, writeFile } = await import('node:fs/promises');
  const { runImplementTurn, implementReply, implementContractSchema } = await import('./preview-implement.js');
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  let submitted: unknown;
  const contract = process.env.PREVIEW_IMPLEMENT_CONTRACT ? implementContractSchema.parse(JSON.parse(await readFile(process.env.PREVIEW_IMPLEMENT_CONTRACT, 'utf8'))) : undefined;

  if (process.env.PREVIEW_IMPLEMENT_EDIT === '1') {
    if (!contract) throw Error('Edit contract required');

    const { runEditTurn, editReply } = await import('./preview-edit.js');
    const keys = ['PATH', 'HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'TMPDIR', 'LANG', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'CURL_CA_BUNDLE', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'];
    const env = Object.fromEntries(keys.flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]!]]));

    const proof = await runEditTurn(contract.work.cwd, query, env, process.env.PREVIEW_IMPLEMENT_CONTINUITY === '1' ? (await import('./preview-implement.js')).implementSession : undefined);

    process.stderr.write(JSON.stringify({ stage: 'edit', ...proof }) + '\n');
    process.stdout.write(editReply + '\n');
  } else {
  const result = await runImplementTurn(contract?.work.cwd ?? process.cwd(), query, contract, changes => { submitted = changes; }, process.env.PREVIEW_IMPLEMENT_RESUME === '1');

  if (contract && result.qualified && submitted && process.env.PREVIEW_IMPLEMENT_RESULT) await writeFile(process.env.PREVIEW_IMPLEMENT_RESULT, JSON.stringify(submitted), { mode: 0o600 });

  process.stderr.write(JSON.stringify({ stage: 'implement', ...result }) + '\n');

  if (result.qualified) process.stdout.write(implementReply + '\n');
  else process.exitCode = 1;
  }
} catch (error) {
  if (process.env.PREVIEW_IMPLEMENT_EDIT === '1') {
    const causes = ['Edit permission rejected', 'Edit evidence parent mismatch', 'Edit Read content mismatch', 'Edit terminal permission denials', 'Edit session mismatch', 'Unexpected edit tool use', 'Unexpected edit result order', 'Failed edit tool result', 'Edit settlement rejected', 'Edit message after settlement', 'Edit initialization required', 'Edit evidence error', 'Edit evidence content mismatch', 'Edit turn unqualified'];
    const index = error instanceof Error ? causes.indexOf(error.message) : -1;

    process.stderr.write(JSON.stringify({ stage: 'edit-sdk-rejected', cause: index < 0 ? 0 : index + 1 }) + '\n');
  }

  process.stderr.write('{"stage":"implement","qualified":false}\n');
  process.exitCode = 1;
}
