import { executeCommand } from './cli-command.js';

async function main() {
  if (process.argv.length !== 2) {
    process.stderr.write('ALOHAK_COMMAND_INVALID\n');

    return 1;
  }

  const chunks: Buffer[] = [];

  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }

  return executeCommand(Buffer.concat(chunks).toString('utf8'), process.env, {
    stdout: text => { process.stdout.write(text); }, stderr: text => { process.stderr.write(text); },
  });
}

try { process.exitCode = await main(); }
catch { process.stderr.write('ALOHAK_OPERATION_FAILED\n'); process.exitCode = 1; }
